CREATE TABLE public.pasture_ai_access_state (model text PRIMARY KEY, message text NOT NULL, status integer NOT NULL, blocked_at timestamptz NOT NULL DEFAULT now());
GRANT ALL ON public.pasture_ai_access_state TO service_role;
ALTER TABLE public.pasture_ai_access_state ENABLE ROW LEVEL SECURITY;