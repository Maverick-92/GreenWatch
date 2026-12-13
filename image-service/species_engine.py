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

PLANTNET_URL = "https:" + "//my-api.plantnet.org/v2/identify/all"
GEMINI_HOST = "https:" + "//generativelanguage.googleapis.com/v1beta/models"
GEMINI_MODELS: List[str] = list(
    dict.fromkeys(
        m
        for m in [
            os.getenv("GEMINI_MODEL", "").strip(),
            "gemini-3.5-flash-lite",
            "gemini-3.8-flash",
            "gemini-3.6-flash",
            "gemini-4-hydrogen",
            "gemini-flash-latest",
        ]
        if m
    )
)


def _prepare_jpeg(raw_bytes: bytes, max_side: int = 1280) -> bytes:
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
        "You are a strict anti-fraud botanical auditor for an outdoor urban tree plantation app in Bengaluru, India.\n"
        "Inspect this image carefully and check ALL four rules:\n"
        "1. PEOPLE / FACES: Are any human faces, selfies, or group photos of people visible? Set contains_people_or_faces=true if any person's face or group of people is in the frame.\n"
        "2. REAL PLANT: Is the main subject a real living plant, sapling, or tree (NOT a cloth, drawing, pattern, plastic plant, bottle, or screen)?\n"
        "3. AUTHENTIC OUTDOOR FIELD SAPLING: Set is_authentic_outdoor_sapling=false if this looks like:\n"
        "   - an indoor decorative houseplant / tabletop pot (e.g., Money Plant / Pothos in a glass jar or ceramic pot indoors),\n"
        "   - a stock photo, watermarked photo, studio/catalog photo, or Google-downloaded promotional image,\n"
        "   - a photograph of a laptop/phone screen or printed picture.\n"
        "   Set is_authentic_outdoor_sapling=true ONLY for genuine outdoor/nursery field photos of saplings or trees.\n"
        "4. SPECIES ID: Identify the species (prefer common Indian species like Neem, Pongamia/Honge, Peepal, Banyan, Ashoka, Rain Tree, Mahogany, Mango, Jamun, Tamarind, Gulmohar, Teak, Bamboo, Hibiscus, etc. when consistent).\n"
        "Return ONLY valid JSON with these exact keys:\n"
        '{"contains_people_or_faces": true/false, "is_plant": true/false, '
        '"is_authentic_outdoor_sapling": true/false, "fraud_reason": "short reason or null", '
        '"common_name": "string or null", "scientific_name": "string or null", '
        '"confidence": 0.0 to 1.0, "object_seen": "short 3-6 word description"}'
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
        },
    }

    errors: List[str] = []
    for model in GEMINI_MODELS:
        url = f"{GEMINI_HOST}/{model}:generateContent"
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
                "contains_people_or_faces": bool(parsed.get("contains_people_or_faces", False)),
                "is_plant": bool(parsed.get("is_plant", True)),
                "is_authentic_outdoor_sapling": bool(parsed.get("is_authentic_outdoor_sapling", True)),
                "fraud_reason": parsed.get("fraud_reason") or None,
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
    pn_key = os.getenv("PLANTNET_API_KEY", "").strip()
    gm_key = os.getenv("GEMINI_API_KEY", "").strip()

    if not pn_key and not gm_key:
        return {
            "is_plant": True,
            "contains_people": False,
            "is_authentic": True,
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

    # 1. Hard reject if people / faces / group photos are present
    if gm.get("ok") and gm.get("contains_people_or_faces"):
        return {
            "is_plant": False,
            "contains_people": True,
            "is_authentic": False,
            "species_common": None,
            "species_scientific": None,
            "species_confidence": 0.0,
            "species_source": "gemini_reject_people",
            "needs_species_review": False,
            "rejection_reason": "People or faces detected in photo. Please photograph only the sapling in the ground.",
            "engine_details": details,
        }

    # 2. Hard fake-plant catch: Gemini says NOT a plant
    pn_score = pn.get("score", 0.0) if pn.get("ok") else 0.0
    if gm.get("ok") and not gm.get("is_plant") and gm.get("score", 0.0) >= 0.55 and pn_score < 0.35:
        seen = gm.get("object_seen") or "non-plant object"
        return {
            "is_plant": False,
            "contains_people": False,
            "is_authentic": False,
            "species_common": None,
            "species_scientific": None,
            "species_confidence": 0.0,
            "species_source": "gemini_reject",
            "needs_species_review": False,
            "rejection_reason": f"No sapling detected (looks like: {seen}).",
            "engine_details": details,
        }

    # 3. Hard reject stock/Google/screen/indoor potted houseplant photos
    if gm.get("ok") and not gm.get("is_authentic_outdoor_sapling"):
        reason = gm.get("fraud_reason") or "Indoor potted houseplant, stock photo, or screen capture detected"
        return {
            "is_plant": False,
            "contains_people": False,
            "is_authentic": False,
            "species_common": gm.get("common_name") or None,
            "species_scientific": gm.get("scientific_name") or None,
            "species_confidence": gm.get("score", 0.0),
            "species_source": "gemini_reject_fraud",
            "needs_species_review": False,
            "rejection_reason": f"Rejected: {reason}. Capture a live outdoor photo of the planted sapling.",
            "engine_details": details,
        }

    pn_valid = pn.get("ok") and pn.get("is_plant") and bool(pn.get("scientific_name"))
    gm_valid = gm.get("ok") and gm.get("is_plant") and bool(gm.get("common_name") or gm.get("scientific_name"))

    if pn_valid and gm_valid and _same_genus(pn.get("scientific_name"), gm.get("scientific_name")):
        best_conf = round(min(0.99, max(pn["score"], gm["score"]) + 0.08), 4)
        return {
            "is_plant": True,
            "contains_people": False,
            "is_authentic": True,
            "species_common": gm["common_name"] or pn["common_name"],
            "species_scientific": pn["scientific_name"],
            "species_confidence": best_conf,
            "species_source": "consensus",
            "needs_species_review": False,
            "rejection_reason": None,
            "engine_details": details,
        }

    if pn_valid and pn["score"] >= 0.30:
        return {
            "is_plant": True,
            "contains_people": False,
            "is_authentic": True,
            "species_common": pn["common_name"],
            "species_scientific": pn["scientific_name"],
            "species_confidence": pn["score"],
            "species_source": "plantnet",
            "needs_species_review": False,
            "rejection_reason": None,
            "engine_details": details,
        }

    if gm_valid and gm["score"] >= 0.45:
        return {
            "is_plant": True,
            "contains_people": False,
            "is_authentic": True,
            "species_common": gm["common_name"] or gm["scientific_name"],
            "species_scientific": gm["scientific_name"] or None,
            "species_confidence": gm["score"],
            "species_source": "gemini",
            "needs_species_review": gm["score"] < 0.65,
            "rejection_reason": None,
            "engine_details": details,
        }

    if pn_valid and pn["score"] > 0.05:
        return {
            "is_plant": True,
            "contains_people": False,
            "is_authentic": True,
            "species_common": pn["common_name"],
            "species_scientific": pn["scientific_name"],
            "species_confidence": pn["score"],
            "species_source": "plantnet_low",
            "needs_species_review": True,
            "rejection_reason": None,
            "engine_details": details,
        }

    return {
        "is_plant": True,
        "contains_people": False,
        "is_authentic": True,
        "species_common": "Unidentified Sapling",
        "species_scientific": None,
        "species_confidence": 0.0,
        "species_source": "fallback",
        "needs_species_review": True,
        "rejection_reason": None,
        "engine_details": details,
    }