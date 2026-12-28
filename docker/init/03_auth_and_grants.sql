-- Allow pure-Docker self-generated UUIDs on public.users & case-insensitive unique emails
ALTER TABLE public.users ALTER COLUMN id SET DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_uniq ON public.users (lower(email));

-- Isolated credentials table (never readable by anon or authenticated roles)
CREATE TABLE IF NOT EXISTS public.user_credentials (
  user_id uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  password_hash text NOT NULL,
  email_verified boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.user_credentials ENABLE ROW LEVEL SECURITY;

-- Base schema & object grants (row-level enforcement stays on RLS policies + triggers)
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role, greenwatch_app;

GRANT SELECT ON ALL TABLES IN SCHEMA public TO anon;
GRANT INSERT ON public.cutting_reports TO anon;

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO authenticated;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO authenticated;

GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO service_role;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO service_role;

-- Lock down sensitive tables explicitly
REVOKE ALL ON public.user_credentials FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.user_credentials TO service_role;

REVOKE ALL ON public.org_passkeys FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.org_passkeys TO service_role;

-- Prevent anon from reading raw PII tables directly (must use public_* views)
REVOKE SELECT ON public.users, public.organizations, public.cutting_reports,
  public.org_student_roster, public.drive_notifications, public.followup_alerts FROM anon;

-- Allow public map/capture views to resolve org_name & volunteer_name without granting anon direct table access
ALTER VIEW public.drives_with_coords SET (security_invoker = false);
ALTER VIEW public.trees_with_coords SET (security_invoker = false);