--
-- PostgreSQL database dump
--


-- Dumped from database version 17.12
-- Dumped by pg_dump version 17.12

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: public; Type: SCHEMA; Schema: -; Owner: -
--

CREATE SCHEMA IF NOT EXISTS public;


--
-- Name: SCHEMA public; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON SCHEMA public IS 'standard public schema';


--
-- Name: get_my_org_id(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_my_org_id() RETURNS uuid
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT organization_id FROM public.users WHERE id = auth.uid();
$$;


--
-- Name: get_my_role(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_my_role() RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT role FROM public.users WHERE id = auth.uid();
$$;


--
-- Name: guard_drive_notification_update(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.guard_drive_notification_update() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF public.get_my_role() <> 'ngo_admin' THEN
    IF (to_jsonb(NEW) - ARRAY['is_read', 'read', 'read_at'])
       IS DISTINCT FROM
       (to_jsonb(OLD) - ARRAY['is_read', 'read', 'read_at']) THEN
      RAISE EXCEPTION 'Only read status may be modified on drive_notifications';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: handle_new_auth_user(); Type: FUNCTION; Schema: public; Owner: -
--



--
-- Name: join_org_by_code(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.join_org_by_code(p_join_code text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_org public.organizations%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF p_join_code IS NULL OR length(trim(p_join_code)) < 4 THEN
    RAISE EXCEPTION 'Invalid join code.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_org
  FROM public.organizations
  WHERE upper(trim(join_code)) = upper(trim(p_join_code))
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Organization join code not found.' USING ERRCODE = 'P0002';
  END IF;

  PERFORM set_config('app.bypass_user_lock', 'true', true);

  UPDATE public.users
  SET organization_id = v_org.id
  WHERE id = v_uid;

  RETURN jsonb_build_object(
    'organization_id', v_org.id,
    'name', v_org.name,
    'org_type', v_org.org_type
  );
END;
$$;


--
-- Name: protect_user_privilege_columns(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.protect_user_privilege_columns() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  -- Allow SQL Editor, service_role, and trusted SECURITY DEFINER RPCs
  IF current_user IN ('postgres', 'supabase_admin', 'service_role')
     OR coalesce(auth.role(), '') = 'service_role'
     OR current_setting('app.bypass_user_lock', true) = 'true' THEN
    RETURN NEW;
  END IF;

  IF NEW.role IS DISTINCT FROM OLD.role THEN
    RAISE EXCEPTION 'Direct role modification is forbidden. Use redeem_org_passkey().'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN
    RAISE EXCEPTION 'Direct organization_id modification is forbidden. Use join_org_by_code() or redeem_org_passkey().'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;


--
-- Name: redeem_org_passkey(text, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.redeem_org_passkey(p_passkey text, p_org_name text DEFAULT NULL::text, p_org_type text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_uid        uuid := auth.uid();
  v_hash       text;
  v_pk         public.org_passkeys%ROWTYPE;
  v_final_name text;
  v_final_type text;
  v_org        public.organizations%ROWTYPE;
  v_code       text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;

  v_hash := encode(sha256(convert_to(trim(coalesce(p_passkey, '')), 'UTF8')), 'hex');

  SELECT * INTO v_pk
  FROM public.org_passkeys
  WHERE passkey_hash = v_hash
    AND is_active = true
    AND uses_count < max_uses
    AND (expires_at IS NULL OR expires_at > now())
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invalid, used, or expired organization passkey.' USING ERRCODE = '42501';
  END IF;

  v_final_name := coalesce(nullif(trim(v_pk.org_name), ''), nullif(trim(p_org_name), ''));
  IF v_final_name IS NULL THEN
    RAISE EXCEPTION 'Organization name is required.' USING ERRCODE = '22023';
  END IF;

  v_final_type := coalesce(nullif(trim(p_org_type), ''), v_pk.org_type, 'ngo');
  IF v_final_type NOT IN ('nss', 'ngo', 'municipal') THEN
    v_final_type := 'ngo';
  END IF;

  -- Link to existing org if name matches case-insensitively, else create new org
  SELECT * INTO v_org
  FROM public.organizations
  WHERE lower(trim(name)) = lower(trim(v_final_name))
  LIMIT 1;

  IF NOT FOUND THEN
    v_code := upper(regexp_replace(left(v_final_name, 8), '[^A-Za-z0-9]', '', 'g'))
              || '-' || lpad((floor(random() * 9000 + 1000))::int::text, 4, '0');
    INSERT INTO public.organizations (name, org_type, join_code, created_by)
    VALUES (v_final_name, v_final_type, v_code, v_uid)
    RETURNING * INTO v_org;
  END IF;

  PERFORM set_config('app.bypass_user_lock', 'true', true);

  UPDATE public.users
  SET role = 'ngo_admin',
      organization_id = v_org.id,
      org_or_usn = coalesce(org_or_usn, v_org.name)
  WHERE id = v_uid;

  UPDATE public.org_passkeys
  SET uses_count = uses_count + 1,
      is_active = CASE WHEN uses_count + 1 >= max_uses THEN false ELSE is_active END
  WHERE id = v_pk.id;

  RETURN jsonb_build_object(
    'organization_id', v_org.id,
    'name', v_org.name,
    'org_type', v_org.org_type,
    'join_code', v_org.join_code,
    'role', 'ngo_admin'
  );
END;
$$;


--
-- Name: run_followup_reminder_job(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.run_followup_reminder_job() RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
declare
  inserted_count int := 0;
  resolved_count int := 0;
begin
  insert into public.followup_alerts (tree_id, drive_id, planted_by, milestone_days, status)
  select f.tree_id, f.drive_id, f.planted_by, f.milestone_days_due, 'due'
  from public.followup_reminders_due f
  where f.milestone_days_due is not null
  on conflict (tree_id, milestone_days) do nothing;

  get diagnostics inserted_count = row_count;

  update public.followup_alerts a
  set status = 'completed', resolved_at = now()
  where a.status = 'due'
    and not exists (
      select 1
      from public.followup_reminders_due f
      where f.tree_id = a.tree_id
        and f.milestone_days_due = a.milestone_days
    );

  get diagnostics resolved_count = row_count;

  return jsonb_build_object(
    'flagged_new', inserted_count,
    'auto_resolved', resolved_count,
    'ran_at', now()
  );
end;
$$;


--
-- Name: sync_tree_status_from_survival(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.sync_tree_status_from_survival() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF NEW.status NOT IN ('Alive', 'Needs Attention', 'Dead') THEN
    RAISE EXCEPTION 'Invalid tree status: %', NEW.status;
  END IF;

  UPDATE public.trees
  SET status = NEW.status
  WHERE id = NEW.tree_id;
  RETURN NEW;
END;
$$;


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: cutting_reports; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cutting_reports (
    id bigint NOT NULL,
    client_id uuid DEFAULT gen_random_uuid() NOT NULL,
    reporter_id uuid,
    location_geom public.geography(Point,4326) NOT NULL,
    photo_url text,
    blur_score double precision,
    image_phash text,
    note text,
    status text DEFAULT 'open'::text,
    created_at timestamp with time zone DEFAULT now(),
    description text,
    violator_category text DEFAULT 'unknown'::text NOT NULL,
    permit_notice_posted boolean DEFAULT false NOT NULL,
    tree_count_estimate integer DEFAULT 1 NOT NULL,
    authority_ref_no text,
    escalated_to text,
    evidence_sha256 text,
    ndvi_delta double precision,
    linked_drive_id bigint,
    CONSTRAINT cutting_reports_status_check CHECK ((status = ANY (ARRAY['open'::text, 'reviewed'::text, 'resolved'::text]))),
    CONSTRAINT cutting_reports_tree_count_chk CHECK (((tree_count_estimate >= 1) AND (tree_count_estimate <= 500))),
    CONSTRAINT cutting_reports_violator_category_chk CHECK ((violator_category = ANY (ARRAY['private_builder'::text, 'civic_contractor'::text, 'civic_agency'::text, 'root_concretization'::text, 'unknown'::text])))
);


--
-- Name: active_clearing_zones; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.active_clearing_zones AS
 SELECT a.id AS report_id,
    public.st_y((a.location_geom)::public.geometry) AS lat,
    public.st_x((a.location_geom)::public.geometry) AS lng,
    (count(b.id))::integer AS nearby_alerts_14d,
    (COALESCE(sum(b.tree_count_estimate), (a.tree_count_estimate)::bigint))::integer AS cluster_trees_affected,
    ((COALESCE(sum(b.tree_count_estimate), (a.tree_count_estimate)::bigint) * 10))::integer AS cluster_canopy_debt
   FROM (public.cutting_reports a
     JOIN public.cutting_reports b ON (((b.created_at >= (now() - '14 days'::interval)) AND public.st_dwithin((a.location_geom)::public.geography, (b.location_geom)::public.geography, (200)::double precision))))
  WHERE ((a.created_at >= (now() - '14 days'::interval)) AND (COALESCE(a.status, 'open'::text) <> 'restored'::text))
  GROUP BY a.id, a.location_geom, a.tree_count_estimate
 HAVING (count(b.id) >= 2);


--
-- Name: cutting_reports_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.cutting_reports ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.cutting_reports_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: plantation_drives; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.plantation_drives (
    id bigint NOT NULL,
    title text NOT NULL,
    organizer_id uuid,
    location_geom public.geography(Point,4326),
    geofence_radius_m integer DEFAULT 500,
    drive_date date NOT NULL,
    target_count integer DEFAULT 0,
    status text DEFAULT 'upcoming'::text,
    organization_id uuid,
    target_semesters integer[],
    target_branches text[],
    site_address text,
    CONSTRAINT plantation_drives_status_check CHECK ((status = ANY (ARRAY['upcoming'::text, 'ongoing'::text, 'completed'::text])))
);


--
-- Name: trees; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.trees (
    id bigint NOT NULL,
    client_id uuid DEFAULT gen_random_uuid() NOT NULL,
    drive_id bigint,
    planted_by uuid,
    species text NOT NULL,
    location_geom public.geography(Point,4326) NOT NULL,
    location_source text DEFAULT 'exif'::text NOT NULL,
    out_of_drive_zone boolean DEFAULT false NOT NULL,
    photo_url text NOT NULL,
    blur_score double precision,
    image_phash text,
    image_dhash text,
    duplicate_flag boolean DEFAULT false NOT NULL,
    admin_verified boolean DEFAULT false NOT NULL,
    planted_date date DEFAULT CURRENT_DATE,
    status text DEFAULT 'Alive'::text,
    created_at timestamp with time zone DEFAULT now(),
    CONSTRAINT trees_location_source_check CHECK ((location_source = ANY (ARRAY['exif'::text, 'live_gps'::text, 'manual'::text]))),
    CONSTRAINT trees_status_check CHECK ((status = ANY (ARRAY['Alive'::text, 'Dead'::text])))
);


--
-- Name: drive_leaderboard; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.drive_leaderboard WITH (security_invoker='true') AS
 SELECT d.id AS drive_id,
    d.title AS area_name,
    public.st_y((d.location_geom)::public.geometry) AS lat,
    public.st_x((d.location_geom)::public.geometry) AS lng,
    d.target_count,
    (count(t.id))::integer AS total_planted,
    (count(t.id) FILTER (WHERE (t.admin_verified = true)))::integer AS verified_saplings,
    (count(t.id) FILTER (WHERE (t.status = 'Alive'::text)))::integer AS alive_count,
    round((((count(t.id) FILTER (WHERE (t.status = 'Alive'::text)))::numeric / (NULLIF(count(t.id), 0))::numeric) * 100.0), 1) AS survival_rate_pct
   FROM (public.plantation_drives d
     LEFT JOIN public.trees t ON ((t.drive_id = d.id)))
  GROUP BY d.id, d.title, d.location_geom, d.target_count
  ORDER BY ((count(t.id) FILTER (WHERE (t.admin_verified = true)))::integer) DESC, ((count(t.id))::integer) DESC;


--
-- Name: drive_notifications; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.drive_notifications (
    id bigint NOT NULL,
    drive_id bigint NOT NULL,
    organization_id uuid NOT NULL,
    recipient_user_id uuid,
    recipient_email text NOT NULL,
    recipient_name text,
    recipient_type text NOT NULL,
    channel text DEFAULT 'in_app'::text NOT NULL,
    delivery_status text DEFAULT 'queued'::text NOT NULL,
    message text NOT NULL,
    is_read boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT drive_notifications_channel_check CHECK ((channel = ANY (ARRAY['in_app'::text, 'email'::text, 'both'::text]))),
    CONSTRAINT drive_notifications_delivery_status_check CHECK ((delivery_status = ANY (ARRAY['queued'::text, 'sent'::text, 'failed'::text, 'in_app_only'::text]))),
    CONSTRAINT drive_notifications_recipient_type_check CHECK ((recipient_type = ANY (ARRAY['registered_volunteer'::text, 'unregistered_student'::text])))
);


--
-- Name: drive_notifications_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.drive_notifications ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.drive_notifications_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: drive_participants; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.drive_participants (
    id bigint NOT NULL,
    drive_id bigint,
    user_id uuid,
    verified_by uuid,
    aicte_hours numeric(4,1) DEFAULT 0
);


--
-- Name: drive_participants_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.drive_participants ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.drive_participants_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: organizations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.organizations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    org_type text DEFAULT 'ngo'::text NOT NULL,
    join_code text,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT organizations_org_type_check CHECK ((org_type = ANY (ARRAY['nss'::text, 'ngo'::text, 'municipal'::text])))
);


--
-- Name: drives_with_coords; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.drives_with_coords WITH (security_invoker='true') AS
 SELECT d.id,
    d.title,
    d.organizer_id,
    d.organization_id,
    o.name AS org_name,
    o.org_type,
    d.target_semesters,
    d.target_branches,
    d.site_address,
    public.st_y((d.location_geom)::public.geometry) AS lat,
    public.st_x((d.location_geom)::public.geometry) AS lng,
    d.geofence_radius_m,
    d.drive_date,
    d.target_count,
    d.status
   FROM (public.plantation_drives d
     LEFT JOIN public.organizations o ON ((o.id = d.organization_id)));


--
-- Name: followup_alerts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.followup_alerts (
    id bigint NOT NULL,
    tree_id bigint NOT NULL,
    drive_id bigint,
    planted_by uuid,
    milestone_days integer NOT NULL,
    status text DEFAULT 'due'::text NOT NULL,
    flagged_at timestamp with time zone DEFAULT now() NOT NULL,
    resolved_at timestamp with time zone,
    CONSTRAINT followup_alerts_milestone_days_check CHECK ((milestone_days = ANY (ARRAY[30, 90, 180]))),
    CONSTRAINT followup_alerts_status_check CHECK ((status = ANY (ARRAY['due'::text, 'completed'::text, 'dismissed'::text])))
);


--
-- Name: followup_alerts_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.followup_alerts_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: followup_alerts_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.followup_alerts_id_seq OWNED BY public.followup_alerts.id;


--
-- Name: survival_logs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.survival_logs (
    id bigint NOT NULL,
    client_id uuid DEFAULT gen_random_uuid() NOT NULL,
    tree_id bigint,
    checked_by uuid,
    status text NOT NULL,
    photo_url text NOT NULL,
    blur_score double precision,
    image_phash text,
    duplicate_flag boolean DEFAULT false,
    checked_at timestamp with time zone DEFAULT now(),
    CONSTRAINT survival_logs_status_check CHECK ((status = ANY (ARRAY['Alive'::text, 'Dead'::text])))
);


--
-- Name: users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.users (
    id uuid NOT NULL,
    name text NOT NULL,
    email text NOT NULL,
    role text DEFAULT 'volunteer'::text NOT NULL,
    org_or_usn text,
    created_at timestamp with time zone DEFAULT now(),
    phone text,
    organization_id uuid,
    branch text,
    semester integer,
    CONSTRAINT users_phone_format_chk CHECK (((phone IS NULL) OR (phone ~ '^([+]91)?[6-9][0-9]{9}$'::text))),
    CONSTRAINT users_role_check CHECK ((role = ANY (ARRAY['ngo_admin'::text, 'volunteer'::text, 'public'::text]))),
    CONSTRAINT users_semester_check CHECK (((semester IS NULL) OR ((semester >= 1) AND (semester <= 8)))),
    CONSTRAINT users_volunteer_usn_format_chk CHECK (((role <> 'volunteer'::text) OR (org_or_usn IS NULL) OR (org_or_usn ~ '^[0-9][A-Z]{2}[0-9]{2}[A-Z]{2}[0-9]{3}(-T)?$'::text)))
);


--
-- Name: followup_reminders_due; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.followup_reminders_due WITH (security_invoker='true') AS
 WITH last_checks AS (
         SELECT survival_logs.tree_id,
            max(survival_logs.checked_at) AS last_checked_at,
            (count(*))::integer AS checkin_count
           FROM public.survival_logs
          GROUP BY survival_logs.tree_id
        ), base AS (
         SELECT t.id AS tree_id,
            t.drive_id,
            d.title AS drive_title,
            t.planted_by,
            u.name AS volunteer_name,
            u.email AS volunteer_email,
            t.species,
            t.status,
            COALESCE(t.planted_date, (t.created_at)::date) AS planted_on,
            (CURRENT_DATE - COALESCE(t.planted_date, (t.created_at)::date)) AS days_since_planted,
            lc.last_checked_at,
            COALESCE(lc.checkin_count, 0) AS checkin_count
           FROM (((public.trees t
             LEFT JOIN public.plantation_drives d ON ((d.id = t.drive_id)))
             LEFT JOIN public.users u ON ((u.id = t.planted_by)))
             LEFT JOIN last_checks lc ON ((lc.tree_id = t.id)))
          WHERE (t.status = 'Alive'::text)
        )
 SELECT tree_id,
    drive_id,
    drive_title,
    planted_by,
    volunteer_name,
    volunteer_email,
    species,
    status,
    planted_on,
    days_since_planted,
    last_checked_at,
    checkin_count,
        CASE
            WHEN ((days_since_planted >= 180) AND ((last_checked_at IS NULL) OR ((last_checked_at)::date < (planted_on + 180)))) THEN 180
            WHEN ((days_since_planted >= 90) AND ((last_checked_at IS NULL) OR ((last_checked_at)::date < (planted_on + 90)))) THEN 90
            WHEN ((days_since_planted >= 30) AND ((last_checked_at IS NULL) OR ((last_checked_at)::date < (planted_on + 30)))) THEN 30
            ELSE NULL::integer
        END AS milestone_days_due
   FROM base
  WHERE (((days_since_planted >= 180) AND ((last_checked_at IS NULL) OR ((last_checked_at)::date < (planted_on + 180)))) OR ((days_since_planted >= 90) AND ((last_checked_at IS NULL) OR ((last_checked_at)::date < (planted_on + 90)))) OR ((days_since_planted >= 30) AND ((last_checked_at IS NULL) OR ((last_checked_at)::date < (planted_on + 30)))))
  ORDER BY days_since_planted DESC;


--
-- Name: org_passkeys; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.org_passkeys (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    passkey_hash text NOT NULL,
    org_name text,
    org_type text DEFAULT 'ngo'::text NOT NULL,
    max_uses integer DEFAULT 1 NOT NULL,
    uses_count integer DEFAULT 0 NOT NULL,
    expires_at timestamp with time zone,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT org_passkeys_max_uses_check CHECK ((max_uses >= 1)),
    CONSTRAINT org_passkeys_org_type_check CHECK ((org_type = ANY (ARRAY['nss'::text, 'ngo'::text, 'municipal'::text])))
);


--
-- Name: org_student_roster; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.org_student_roster (
    id bigint NOT NULL,
    organization_id uuid NOT NULL,
    name text NOT NULL,
    usn text NOT NULL,
    branch text NOT NULL,
    semester integer NOT NULL,
    email text NOT NULL,
    phone text,
    uploaded_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT org_student_roster_semester_check CHECK (((semester >= 1) AND (semester <= 8)))
);


--
-- Name: org_student_roster_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.org_student_roster ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.org_student_roster_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: plantation_drives_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.plantation_drives ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.plantation_drives_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: public_cutting_reports; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.public_cutting_reports AS
 SELECT id,
    public.st_y((location_geom)::public.geometry) AS lat,
    public.st_x((location_geom)::public.geometry) AS lng,
    photo_url,
    COALESCE(description, note) AS description,
    COALESCE(note, description) AS note,
    status,
    created_at,
    violator_category,
    permit_notice_posted,
    tree_count_estimate,
    authority_ref_no,
    escalated_to,
    evidence_sha256,
    ndvi_delta,
    linked_drive_id
   FROM public.cutting_reports;


--
-- Name: public_organizations; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.public_organizations AS
 SELECT id,
    name,
    org_type,
    created_at
   FROM public.organizations;


--
-- Name: species_survival_stats; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.species_survival_stats WITH (security_invoker='true') AS
 SELECT COALESCE(NULLIF(TRIM(BOTH FROM species), ''::text), 'Unidentified Sapling'::text) AS species,
    (count(*))::integer AS total_planted,
    (count(*) FILTER (WHERE (admin_verified = true)))::integer AS verified_count,
    (count(*) FILTER (WHERE (status = 'Alive'::text)))::integer AS alive_count,
    (count(*) FILTER (WHERE (status = 'Dead'::text)))::integer AS dead_count,
    round((((count(*) FILTER (WHERE (status = 'Alive'::text)))::numeric / (NULLIF(count(*), 0))::numeric) * 100.0), 1) AS survival_rate_pct
   FROM public.trees
  GROUP BY COALESCE(NULLIF(TRIM(BOTH FROM species), ''::text), 'Unidentified Sapling'::text)
  ORDER BY ((count(*))::integer) DESC, (round((((count(*) FILTER (WHERE (status = 'Alive'::text)))::numeric / (NULLIF(count(*), 0))::numeric) * 100.0), 1)) DESC;


--
-- Name: survival_logs_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.survival_logs ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.survival_logs_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: trees_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.trees ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.trees_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: trees_with_coords; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.trees_with_coords WITH (security_invoker='true') AS
 SELECT t.id,
    t.client_id,
    t.drive_id,
    d.title AS drive_title,
    d.organization_id,
    o.name AS org_name,
    t.planted_by,
    u.name AS volunteer_name,
    u.org_or_usn,
    t.species,
    public.st_y((t.location_geom)::public.geometry) AS lat,
    public.st_x((t.location_geom)::public.geometry) AS lng,
    t.location_source,
    t.out_of_drive_zone,
    t.photo_url,
    t.blur_score,
    t.image_phash,
    t.duplicate_flag,
    t.admin_verified,
    t.planted_date,
    t.status,
    t.created_at
   FROM (((public.trees t
     LEFT JOIN public.plantation_drives d ON ((d.id = t.drive_id)))
     LEFT JOIN public.organizations o ON ((o.id = d.organization_id)))
     LEFT JOIN public.users u ON ((u.id = t.planted_by)));


--
-- Name: volunteer_leaderboard; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.volunteer_leaderboard AS
 SELECT u.id AS user_id,
    u.name,
    u.organization_id,
    (count(t.id))::integer AS total_planted,
    (count(t.id) FILTER (WHERE (t.admin_verified = true)))::integer AS verified_saplings,
    (count(t.id) FILTER (WHERE ((t.admin_verified = true) AND (t.status = 'Alive'::text))))::integer AS verified_alive,
    round((((count(t.id) FILTER (WHERE (t.status = 'Alive'::text)))::numeric / (NULLIF(count(t.id), 0))::numeric) * 100.0), 1) AS survival_rate_pct,
    min(COALESCE(t.planted_date, (t.created_at)::date)) AS first_planted_on,
    max(COALESCE(t.planted_date, (t.created_at)::date)) AS last_planted_on
   FROM (public.users u
     JOIN public.trees t ON ((t.planted_by = u.id)))
  WHERE ((u.role <> 'ngo_admin'::text) AND (u.organization_id IS NOT NULL) AND (u.organization_id = public.get_my_org_id()))
  GROUP BY u.id, u.name, u.organization_id
  ORDER BY ((count(t.id) FILTER (WHERE (t.admin_verified = true)))::integer) DESC, ((count(t.id) FILTER (WHERE ((t.admin_verified = true) AND (t.status = 'Alive'::text))))::integer) DESC;


--
-- Name: volunteer_trust_scores; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.volunteer_trust_scores WITH (security_invoker='true') AS
 WITH ordered_trees AS (
         SELECT t.id,
            t.planted_by,
            t.duplicate_flag,
            t.out_of_drive_zone,
            t.blur_score,
            t.admin_verified,
            t.status,
            t.created_at,
                CASE
                    WHEN (EXTRACT(epoch FROM (t.created_at - lag(t.created_at) OVER (PARTITION BY t.planted_by ORDER BY t.created_at))) < (45)::numeric) THEN 1
                    ELSE 0
                END AS is_burst
           FROM public.trees t
        ), agg AS (
         SELECT u.id AS user_id,
            u.name,
            u.email,
            u.org_or_usn,
            u.role,
            (count(o.id))::integer AS total_uploads,
            (count(o.id) FILTER (WHERE (o.admin_verified = true)))::integer AS verified_uploads,
            (count(o.id) FILTER (WHERE (o.duplicate_flag = true)))::integer AS duplicate_hits,
            (count(o.id) FILTER (WHERE (o.out_of_drive_zone = true)))::integer AS geofence_flags,
            (count(o.id) FILTER (WHERE (COALESCE(o.blur_score, (150)::double precision) < (120)::double precision)))::integer AS low_blur_hits,
            (COALESCE(sum(o.is_burst), (0)::bigint))::integer AS burst_hits,
            round((COALESCE(avg(o.blur_score), (0)::double precision))::numeric, 1) AS avg_blur_score
           FROM (public.users u
             LEFT JOIN ordered_trees o ON ((o.planted_by = u.id)))
          GROUP BY u.id, u.name, u.email, u.org_or_usn, u.role
        ), scored AS (
         SELECT agg.user_id,
            agg.name,
            agg.email,
            agg.org_or_usn,
            agg.role,
            agg.total_uploads,
            agg.verified_uploads,
            agg.duplicate_hits,
            agg.geofence_flags,
            agg.low_blur_hits,
            agg.burst_hits,
            agg.avg_blur_score,
            GREATEST(0, LEAST(100, ((((100 - LEAST(45, (agg.duplicate_hits * 18))) - LEAST(25, (agg.geofence_flags * 10))) - LEAST(15, (agg.low_blur_hits * 5))) - LEAST(15, (agg.burst_hits * 5))))) AS trust_score
           FROM agg
        )
 SELECT user_id,
    name,
    email,
    org_or_usn,
    role,
    total_uploads,
    verified_uploads,
    duplicate_hits,
    geofence_flags,
    low_blur_hits,
    burst_hits,
    avg_blur_score,
    trust_score,
        CASE
            WHEN (trust_score >= 80) THEN 'high'::text
            WHEN (trust_score >= 55) THEN 'medium'::text
            ELSE 'low'::text
        END AS trust_tier,
    (trust_score < 55) AS requires_manual_review
   FROM scored
  ORDER BY trust_score DESC, verified_uploads DESC;


--
-- Name: followup_alerts id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.followup_alerts ALTER COLUMN id SET DEFAULT nextval('public.followup_alerts_id_seq'::regclass);


--
-- Name: cutting_reports cutting_reports_client_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cutting_reports
    ADD CONSTRAINT cutting_reports_client_id_key UNIQUE (client_id);


--
-- Name: cutting_reports cutting_reports_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cutting_reports
    ADD CONSTRAINT cutting_reports_pkey PRIMARY KEY (id);


--
-- Name: drive_notifications drive_notifications_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.drive_notifications
    ADD CONSTRAINT drive_notifications_pkey PRIMARY KEY (id);


--
-- Name: drive_participants drive_participants_drive_id_user_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.drive_participants
    ADD CONSTRAINT drive_participants_drive_id_user_id_key UNIQUE (drive_id, user_id);


--
-- Name: drive_participants drive_participants_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.drive_participants
    ADD CONSTRAINT drive_participants_pkey PRIMARY KEY (id);


--
-- Name: followup_alerts followup_alerts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.followup_alerts
    ADD CONSTRAINT followup_alerts_pkey PRIMARY KEY (id);


--
-- Name: followup_alerts followup_alerts_tree_id_milestone_days_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.followup_alerts
    ADD CONSTRAINT followup_alerts_tree_id_milestone_days_key UNIQUE (tree_id, milestone_days);


--
-- Name: org_passkeys org_passkeys_passkey_hash_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.org_passkeys
    ADD CONSTRAINT org_passkeys_passkey_hash_key UNIQUE (passkey_hash);


--
-- Name: org_passkeys org_passkeys_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.org_passkeys
    ADD CONSTRAINT org_passkeys_pkey PRIMARY KEY (id);


--
-- Name: org_student_roster org_student_roster_organization_id_email_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.org_student_roster
    ADD CONSTRAINT org_student_roster_organization_id_email_key UNIQUE (organization_id, email);


--
-- Name: org_student_roster org_student_roster_organization_id_usn_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.org_student_roster
    ADD CONSTRAINT org_student_roster_organization_id_usn_key UNIQUE (organization_id, usn);


--
-- Name: org_student_roster org_student_roster_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.org_student_roster
    ADD CONSTRAINT org_student_roster_pkey PRIMARY KEY (id);


--
-- Name: organizations organizations_join_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.organizations
    ADD CONSTRAINT organizations_join_code_key UNIQUE (join_code);


--
-- Name: organizations organizations_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.organizations
    ADD CONSTRAINT organizations_name_key UNIQUE (name);


--
-- Name: organizations organizations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.organizations
    ADD CONSTRAINT organizations_pkey PRIMARY KEY (id);


--
-- Name: plantation_drives plantation_drives_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.plantation_drives
    ADD CONSTRAINT plantation_drives_pkey PRIMARY KEY (id);


--
-- Name: survival_logs survival_logs_client_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.survival_logs
    ADD CONSTRAINT survival_logs_client_id_key UNIQUE (client_id);


--
-- Name: survival_logs survival_logs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.survival_logs
    ADD CONSTRAINT survival_logs_pkey PRIMARY KEY (id);


--
-- Name: trees trees_client_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trees
    ADD CONSTRAINT trees_client_id_key UNIQUE (client_id);


--
-- Name: trees trees_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trees
    ADD CONSTRAINT trees_pkey PRIMARY KEY (id);


--
-- Name: users users_email_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_email_key UNIQUE (email);


--
-- Name: users users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);


--
-- Name: idx_cutting_geom; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_cutting_geom ON public.cutting_reports USING gist (location_geom);


--
-- Name: idx_drive_notif_drive; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_drive_notif_drive ON public.drive_notifications USING btree (drive_id, recipient_type);


--
-- Name: idx_drive_notif_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_drive_notif_user ON public.drive_notifications USING btree (recipient_user_id, is_read, created_at DESC);


--
-- Name: idx_drives_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_drives_org ON public.plantation_drives USING btree (organization_id);


--
-- Name: idx_roster_org_sem; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_roster_org_sem ON public.org_student_roster USING btree (organization_id, semester);


--
-- Name: idx_survival_checked_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_survival_checked_at ON public.survival_logs USING btree (checked_at DESC);


--
-- Name: idx_trees_created_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_trees_created_at ON public.trees USING btree (created_at DESC);


--
-- Name: idx_trees_geom; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_trees_geom ON public.trees USING gist (location_geom);


--
-- Name: idx_trees_phash; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_trees_phash ON public.trees USING btree (image_phash);


--
-- Name: idx_users_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_users_org ON public.users USING btree (organization_id);


--
-- Name: organizations_name_lower_uidx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX organizations_name_lower_uidx ON public.organizations USING btree (lower(TRIM(BOTH FROM name)));


--
-- Name: drive_notifications trg_guard_drive_notification_update; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_guard_drive_notification_update BEFORE UPDATE ON public.drive_notifications FOR EACH ROW EXECUTE FUNCTION public.guard_drive_notification_update();


--
-- Name: users trg_protect_user_privilege_columns; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_protect_user_privilege_columns BEFORE UPDATE ON public.users FOR EACH ROW EXECUTE FUNCTION public.protect_user_privilege_columns();


--
-- Name: survival_logs trg_sync_tree_status; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_sync_tree_status AFTER INSERT ON public.survival_logs FOR EACH ROW EXECUTE FUNCTION public.sync_tree_status_from_survival();


--
-- Name: cutting_reports cutting_reports_linked_drive_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cutting_reports
    ADD CONSTRAINT cutting_reports_linked_drive_id_fkey FOREIGN KEY (linked_drive_id) REFERENCES public.plantation_drives(id) ON DELETE SET NULL;


--
-- Name: cutting_reports cutting_reports_reporter_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cutting_reports
    ADD CONSTRAINT cutting_reports_reporter_id_fkey FOREIGN KEY (reporter_id) REFERENCES public.users(id);


--
-- Name: drive_notifications drive_notifications_drive_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.drive_notifications
    ADD CONSTRAINT drive_notifications_drive_id_fkey FOREIGN KEY (drive_id) REFERENCES public.plantation_drives(id) ON DELETE CASCADE;


--
-- Name: drive_notifications drive_notifications_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.drive_notifications
    ADD CONSTRAINT drive_notifications_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: drive_notifications drive_notifications_recipient_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.drive_notifications
    ADD CONSTRAINT drive_notifications_recipient_user_id_fkey FOREIGN KEY (recipient_user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: drive_participants drive_participants_drive_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.drive_participants
    ADD CONSTRAINT drive_participants_drive_id_fkey FOREIGN KEY (drive_id) REFERENCES public.plantation_drives(id) ON DELETE CASCADE;


--
-- Name: drive_participants drive_participants_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.drive_participants
    ADD CONSTRAINT drive_participants_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: drive_participants drive_participants_verified_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.drive_participants
    ADD CONSTRAINT drive_participants_verified_by_fkey FOREIGN KEY (verified_by) REFERENCES public.users(id);


--
-- Name: followup_alerts followup_alerts_drive_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.followup_alerts
    ADD CONSTRAINT followup_alerts_drive_id_fkey FOREIGN KEY (drive_id) REFERENCES public.plantation_drives(id) ON DELETE SET NULL;


--
-- Name: followup_alerts followup_alerts_planted_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.followup_alerts
    ADD CONSTRAINT followup_alerts_planted_by_fkey FOREIGN KEY (planted_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: followup_alerts followup_alerts_tree_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.followup_alerts
    ADD CONSTRAINT followup_alerts_tree_id_fkey FOREIGN KEY (tree_id) REFERENCES public.trees(id) ON DELETE CASCADE;


--
-- Name: org_student_roster org_student_roster_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.org_student_roster
    ADD CONSTRAINT org_student_roster_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: org_student_roster org_student_roster_uploaded_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.org_student_roster
    ADD CONSTRAINT org_student_roster_uploaded_by_fkey FOREIGN KEY (uploaded_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: organizations organizations_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.organizations
    ADD CONSTRAINT organizations_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: plantation_drives plantation_drives_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.plantation_drives
    ADD CONSTRAINT plantation_drives_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE SET NULL;


--
-- Name: plantation_drives plantation_drives_organizer_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.plantation_drives
    ADD CONSTRAINT plantation_drives_organizer_id_fkey FOREIGN KEY (organizer_id) REFERENCES public.users(id);


--
-- Name: survival_logs survival_logs_checked_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.survival_logs
    ADD CONSTRAINT survival_logs_checked_by_fkey FOREIGN KEY (checked_by) REFERENCES public.users(id);


--
-- Name: survival_logs survival_logs_tree_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.survival_logs
    ADD CONSTRAINT survival_logs_tree_id_fkey FOREIGN KEY (tree_id) REFERENCES public.trees(id) ON DELETE CASCADE;


--
-- Name: trees trees_drive_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trees
    ADD CONSTRAINT trees_drive_id_fkey FOREIGN KEY (drive_id) REFERENCES public.plantation_drives(id);


--
-- Name: trees trees_planted_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trees
    ADD CONSTRAINT trees_planted_by_fkey FOREIGN KEY (planted_by) REFERENCES public.users(id);


--
-- Name: users users_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--



--
-- Name: users users_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE SET NULL;


--
-- Name: cutting_reports Admins read raw cutting reports; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admins read raw cutting reports" ON public.cutting_reports FOR SELECT TO authenticated USING ((public.get_my_role() = 'ngo_admin'::text));


--
-- Name: cutting_reports Admins update cutting reports; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admins update cutting reports" ON public.cutting_reports FOR UPDATE TO authenticated USING ((public.get_my_role() = 'ngo_admin'::text)) WITH CHECK ((public.get_my_role() = 'ngo_admin'::text));


--
-- Name: cutting_reports Anyone submit cutting alert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Anyone submit cutting alert" ON public.cutting_reports FOR INSERT WITH CHECK (true);


--
-- Name: drive_notifications Org admins insert drive notifications; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Org admins insert drive notifications" ON public.drive_notifications FOR INSERT TO authenticated WITH CHECK ((EXISTS ( SELECT 1
   FROM public.users u
  WHERE ((u.id = auth.uid()) AND (u.role = 'ngo_admin'::text) AND (u.organization_id = drive_notifications.organization_id)))));


--
-- Name: org_student_roster Org admins manage roster; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Org admins manage roster" ON public.org_student_roster TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.users u
  WHERE ((u.id = auth.uid()) AND (u.role = 'ngo_admin'::text) AND (u.organization_id = org_student_roster.organization_id))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public.users u
  WHERE ((u.id = auth.uid()) AND (u.role = 'ngo_admin'::text) AND (u.organization_id = org_student_roster.organization_id)))));


--
-- Name: survival_logs Public read survival; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Public read survival" ON public.survival_logs FOR SELECT USING (true);


--
-- Name: trees Public read trees; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Public read trees" ON public.trees FOR SELECT USING (true);


--
-- Name: drive_notifications Users mark own notifications read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users mark own notifications read" ON public.drive_notifications FOR UPDATE TO authenticated USING ((recipient_user_id = auth.uid())) WITH CHECK ((recipient_user_id = auth.uid()));


--
-- Name: drive_notifications Users read own drive notifications; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users read own drive notifications" ON public.drive_notifications FOR SELECT TO authenticated USING (((recipient_user_id = auth.uid()) OR (EXISTS ( SELECT 1
   FROM public.users u
  WHERE ((u.id = auth.uid()) AND (u.role = 'ngo_admin'::text) AND (u.organization_id = drive_notifications.organization_id))))));


--
-- Name: cutting_reports; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.cutting_reports ENABLE ROW LEVEL SECURITY;

--
-- Name: drive_notifications; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.drive_notifications ENABLE ROW LEVEL SECURITY;

--
-- Name: drive_participants; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.drive_participants ENABLE ROW LEVEL SECURITY;

--
-- Name: followup_alerts; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.followup_alerts ENABLE ROW LEVEL SECURITY;

--
-- Name: organizations org_admin_select_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY org_admin_select_own ON public.organizations FOR SELECT TO authenticated USING (((id = public.get_my_org_id()) AND (public.get_my_role() = ANY (ARRAY['ngo_admin'::text, 'admin'::text, 'super_admin'::text]))));


--
-- Name: organizations org_admin_update_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY org_admin_update_own ON public.organizations FOR UPDATE TO authenticated USING (((id = public.get_my_org_id()) AND (public.get_my_role() = ANY (ARRAY['ngo_admin'::text, 'admin'::text, 'super_admin'::text])))) WITH CHECK ((id = public.get_my_org_id()));


--
-- Name: trees org_admins_delete_own_org_trees; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY org_admins_delete_own_org_trees ON public.trees FOR DELETE TO authenticated USING (((public.get_my_role() = 'ngo_admin'::text) AND (EXISTS ( SELECT 1
   FROM public.plantation_drives d
  WHERE ((d.id = trees.drive_id) AND (d.organization_id IS NOT NULL) AND (d.organization_id = public.get_my_org_id()))))));


--
-- Name: plantation_drives org_admins_manage_own_org_drives; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY org_admins_manage_own_org_drives ON public.plantation_drives TO authenticated USING (((public.get_my_role() = 'ngo_admin'::text) AND (organization_id IS NOT NULL) AND (organization_id = public.get_my_org_id()))) WITH CHECK (((public.get_my_role() = 'ngo_admin'::text) AND (organization_id IS NOT NULL) AND (organization_id = public.get_my_org_id())));


--
-- Name: trees org_admins_update_own_org_trees; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY org_admins_update_own_org_trees ON public.trees FOR UPDATE TO authenticated USING (((public.get_my_role() = 'ngo_admin'::text) AND (EXISTS ( SELECT 1
   FROM public.plantation_drives d
  WHERE ((d.id = trees.drive_id) AND (d.organization_id IS NOT NULL) AND (d.organization_id = public.get_my_org_id())))))) WITH CHECK (((public.get_my_role() = 'ngo_admin'::text) AND (EXISTS ( SELECT 1
   FROM public.plantation_drives d
  WHERE ((d.id = trees.drive_id) AND (d.organization_id IS NOT NULL) AND (d.organization_id = public.get_my_org_id()))))));


--
-- Name: org_passkeys; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.org_passkeys ENABLE ROW LEVEL SECURITY;

--
-- Name: org_student_roster; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.org_student_roster ENABLE ROW LEVEL SECURITY;

--
-- Name: organizations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.organizations ENABLE ROW LEVEL SECURITY;

--
-- Name: survival_logs owner_or_org_admin_insert_survival; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY owner_or_org_admin_insert_survival ON public.survival_logs FOR INSERT TO authenticated WITH CHECK (((auth.uid() = checked_by) AND (EXISTS ( SELECT 1
   FROM (public.trees t
     LEFT JOIN public.plantation_drives d ON ((d.id = t.drive_id)))
  WHERE ((t.id = survival_logs.tree_id) AND ((t.planted_by = auth.uid()) OR ((public.get_my_role() = 'ngo_admin'::text) AND (d.organization_id IS NOT NULL) AND (d.organization_id = public.get_my_org_id()))))))));


--
-- Name: plantation_drives; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.plantation_drives ENABLE ROW LEVEL SECURITY;

--
-- Name: plantation_drives public_read_drives; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY public_read_drives ON public.plantation_drives FOR SELECT TO authenticated, anon USING (true);


--
-- Name: survival_logs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.survival_logs ENABLE ROW LEVEL SECURITY;

--
-- Name: trees; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.trees ENABLE ROW LEVEL SECURITY;

--
-- Name: users; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;

--
-- Name: users users_select_own_or_org_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY users_select_own_or_org_admin ON public.users FOR SELECT TO authenticated USING (((auth.uid() = id) OR ((public.get_my_role() = 'ngo_admin'::text) AND (organization_id IS NOT NULL) AND (organization_id = public.get_my_org_id()))));


--
-- Name: users users_update_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY users_update_own ON public.users FOR UPDATE TO authenticated USING ((auth.uid() = id)) WITH CHECK ((auth.uid() = id));


--
-- Name: trees volunteers_insert_own_trees; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY volunteers_insert_own_trees ON public.trees FOR INSERT TO authenticated WITH CHECK (((planted_by = auth.uid()) AND (admin_verified = false) AND ((drive_id IS NULL) OR (EXISTS ( SELECT 1
   FROM public.plantation_drives d
  WHERE ((d.id = trees.drive_id) AND ((d.organization_id IS NULL) OR (d.organization_id = public.get_my_org_id()))))))));


--
-- Name: followup_alerts volunteers_read_own_alerts; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY volunteers_read_own_alerts ON public.followup_alerts FOR SELECT TO authenticated USING ((planted_by = auth.uid()));


--
-- PostgreSQL database dump complete
--


