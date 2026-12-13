import base64
import io
import json
import os
import re
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Dict, List, Optional

import requests
from PIL import Image

try:
    from dotenv import load_dotenv
    load_dotenv()
except ImportError:
    pass

PLANTNET_URL = "https://my-api.plantnet.org/v2/identify/all"
GEMINI_MODELS: List[str] = list(
    dict.fromkeys(
        m
        for m in [
            os.getenv("GEMINI_MODEL", "").strip(),
            "gemini-3.5-flash-lite",
            "gemini-3.6-flash",
            "gemini-3.8-flash",
        ]
        if m
    )
)


def _prepare_jpeg(raw_bytes: bytes, max_side: int = 1280) -> bytes:
    """Normalize any phone photo (PNG/WEBP/huge JPEG) into a fast ~1280px RGB JPEG."""
    with Image.open(io.BytesIO(raw_bytes)) as img:
        w, h = img.size
        longest = max(w, h)
        if img.format == "JPEG" and img.mode == "RGB" and longest <= max_side:
            return raw_bytes

        rgb = img.convert("RGB")
        if longest > max_side:
            scale = max_side / float(longest)
            rgb = rgb.resize((max(1, int(w * scale)), max(1, int(h * scale))), Image.LANCZOS)
        buf = io.BytesIO()
        rgb.save(buf, format="JPEG", quality=88)
        return buf.getvalue()


def _parse_json_object(text: str) -> Dict[str, Any]:
    cleaned = text.strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned, flags=re.IGNORECASE)
        cleaned = re.sub(r"\s*```$", "", cleaned)
    parsed = json.loads(cleaned)
    if isinstance(parsed, list) and parsed and isinstance(parsed[0], dict):
        return parsed[0]
    if not isinstance(parsed, dict):
        raise ValueError("Expected JSON object from Gemini")
    return parsed


def _call_plantnet(jpeg_bytes: bytes, api_key: str) -> Dict[str, Any]:
    if not api_key:
        return {"ok": False, "reason": "no_key"}
    try:
        resp = requests.post(
            PLANTNET_URL,
            params={"api-key": api_key, "lang": "en", "nb-results": 3},
            files=[("images", ("sapling.jpg", jpeg_bytes, "image/jpeg"))],
            data={"organs": "auto"},
            timeout=18,
        )
        if resp.status_code == 404:
            return {"ok": True, "is_plant": False, "score": 0.0, "reason": "not_recognized"}
        if not resp.ok:
            return {"ok": False, "reason": f"HTTP {resp.status_code}: {resp.text[:160]}"}
        results = resp.json().get("results") or []
        if not results:
            return {"ok": True, "is_plant": False, "score": 0.0, "reason": "empty_results"}

        top = results[0]
        sp = top.get("species") or {}
        sci = sp.get("scientificNameWithoutAuthor") or sp.get("scientificName") or ""
        common_list = sp.get("commonNames") or []
        common = common_list[0] if common_list else sci
        score = float(top.get("score") or 0.0)
        return {
            "ok": True,
            "is_plant": True,
            "common_name": common,
            "scientific_name": sci,
            "score": round(score, 4),
        }
    except Exception as exc:
        return {"ok": False, "reason": str(exc)}


def _call_gemini(jpeg_bytes: bytes, api_key: str) -> Dict[str, Any]:
    if not api_key:
        return {"ok": False, "reason": "no_key"}

    prompt = (
        "You are a botanical verification assistant for an urban tree plantation app in India (Bengaluru). "
        "Inspect this photo carefully.\n"
        "1. First decide if the main subject is a real living plant, sapling, seedling, flower, or tree "
        "(NOT a green cloth, bottle, drawing, grid, screen, keyboard, shoe, plastic plant, or blurry wall).\n"
        "2. If it IS a real plant/sapling, identify the most likely species (prefer common Indian plantation "
        "species like Neem, Pongamia/Honge, Peepal, Banyan, Ashoka, Rain Tree, Mahogany, Mango, Jamun, "
        "Tamarind, Gulmohar, Teak, Bamboo, etc. when visually consistent).\n"
        "Return ONLY valid JSON with these exact keys:\n"
        '{"is_plant": true/false, "common_name": "string or null", '
        '"scientific_name": "string or null", "confidence": 0.0 to 1.0, '
        '"object_seen": "short 3-6 word description"}'
    )
    payload = {
        "contents": [
            {
                "parts": [
                    {"text": prompt},
                    {
                        "inline_data": {
                            "mime_type": "image/jpeg",
                            "data": base64.b64encode(jpeg_bytes).decode("ascii"),
                        }
                    },
                ]
            }
        ],
        "generationConfig": {
            "responseMimeType": "application/json",
            "thinkingConfig": {"thinkingLevel": "minimal"},
        },
    }

    errors: List[str] = []
    for model in GEMINI_MODELS:
        url = f"[https://generativelanguage.googleapis.com/v1beta/models/](https://generativelanguage.googleapis.com/v1beta/models/){model}:generateContent"
        try:
            resp = requests.post(
                url,
                headers={"x-goog-api-key": api_key, "Content-Type": "application/json"},
                json=payload,
                timeout=18,
            )
            if not resp.ok:
                errors.append(f"{model}: HTTP {resp.status_code} {resp.text[:140]}")
                continue
            data = resp.json()
            parts = data["candidates"][0]["content"].get("parts") or []
            text_parts = [p.get("text", "") for p in parts if not p.get("thought") and p.get("text")]
            if not text_parts:
                errors.append(f"{model}: empty text parts")
                continue
            parsed = _parse_json_object(text_parts[-1])
            return {
                "ok": True,
                "model": model,
                "is_plant": bool(parsed.get("is_plant", True)),
                "common_name": parsed.get("common_name") or "",
                "scientific_name": parsed.get("scientific_name") or "",
                "score": round(float(parsed.get("confidence") or 0.0), 4),
                "object_seen": parsed.get("object_seen") or "",
            }
        except Exception as exc:
            errors.append(f"{model}: {exc}")

    return {"ok": False, "reason": " | ".join(errors)}


def _same_genus(sci_a: Optional[str], sci_b: Optional[str]) -> bool:
    if not sci_a or not sci_b:
        return False
    return sci_a.strip().split()[0].lower() == sci_b.strip().split()[0].lower()


def identify_species(raw_bytes: bytes) -> Dict[str, Any]:
    """Run Pl@ntNet v2 and Gemini in parallel and arbitrate the best match."""
    pn_key = os.getenv("PLANTNET_API_KEY", "").strip()
    gm_key = os.getenv("GEMINI_API_KEY", "").strip()

    if not pn_key and not gm_key:
        return {
            "is_plant": True,
            "species_common": "Unidentified Sapling",
            "species_scientific": None,
            "species_confidence": 0.0,
            "species_source": "unconfigured",
            "needs_species_review": True,
            "rejection_reason": None,
            "engine_details": {},
        }

    jpeg_bytes = _prepare_jpeg(raw_bytes)
    with ThreadPoolExecutor(max_workers=2) as pool:
        f_pn = pool.submit(_call_plantnet, jpeg_bytes, pn_key)
        f_gm = pool.submit(_call_gemini, jpeg_bytes, gm_key)
        pn = f_pn.result()
        gm = f_gm.result()

    details = {"plantnet": pn, "gemini": gm}

    # 1. Hard fake-plant catch: Gemini says NOT a plant AND Pl@ntNet has no strong match
    pn_score = pn.get("score", 0.0) if pn.get("ok") else 0.0
    if gm.get("ok") and not gm.get("is_plant") and gm.get("score", 0.0) >= 0.65 and pn_score < 0.35:
        seen = gm.get("object_seen") or "non-plant object"
        return {
            "is_plant": False,
            "species_common": None,
            "species_scientific": None,
            "species_confidence": 0.0,
            "species_source": "gemini_reject",
            "needs_species_review": False,
            "rejection_reason": f"No sapling detected (looks like: {seen}).",
            "engine_details": details,
        }

    pn_valid = pn.get("ok") and pn.get("is_plant") and bool(pn.get("scientific_name"))
    gm_valid = gm.get("ok") and gm.get("is_plant") and bool(gm.get("common_name") or gm.get("scientific_name"))

    # 2. Both agree on genus -> Consensus Match
    if pn_valid and gm_valid and _same_genus(pn.get("scientific_name"), gm.get("scientific_name")):
        best_conf = round(min(0.99, max(pn["score"], gm["score"]) + 0.08), 4)
        return {
            "is_plant": True,
            "species_common": gm["common_name"] or pn["common_name"],
            "species_scientific": pn["scientific_name"],
            "species_confidence": best_conf,
            "species_source": "consensus",
            "needs_species_review": False,
            "rejection_reason": None,
            "engine_details": details,
        }

    # 3. Pl@ntNet confident botanical match
    if pn_valid and pn["score"] >= 0.30:
        return {
            "is_plant": True,
            "species_common": pn["common_name"],
            "species_scientific": pn["scientific_name"],
            "species_confidence": pn["score"],
            "species_source": "plantnet",
            "needs_species_review": False,
            "rejection_reason": None,
            "engine_details": details,
        }

    # 4. Gemini handles young nursery saplings where Pl@ntNet scores low
    if gm_valid and gm["score"] >= 0.45:
        return {
            "is_plant": True,
            "species_common": gm["common_name"] or gm["scientific_name"],
            "species_scientific": gm["scientific_name"] or None,
            "species_confidence": gm["score"],
            "species_source": "gemini",
            "needs_species_review": gm["score"] < 0.65,
            "rejection_reason": None,
            "engine_details": details,
        }

    # 5. Weak Pl@ntNet match -> accept as sapling, flag for optional check
    if pn_valid and pn["score"] > 0.05:
        return {
            "is_plant": True,
            "species_common": pn["common_name"],
            "species_scientific": pn["scientific_name"],
            "species_confidence": pn["score"],
            "species_source": "plantnet_low",
            "needs_species_review": True,
            "rejection_reason": None,
            "engine_details": details,
        }

    # 6. Graceful fallback if both APIs timed out or hit quota (trust OpenCV gate)
    return {
        "is_plant": True,
        "species_common": "Unidentified Sapling",
        "species_scientific": None,
        "species_confidence": 0.0,
        "species_source": "fallback",
        "needs_species_review": True,
        "rejection_reason": None,
        "engine_details": details,
    }