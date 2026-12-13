-- Migration: Individual livestock registry (herd_animals) for visual Re-ID and missing-animal alerts

CREATE TABLE IF NOT EXISTS public.herd_animals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT '',
  species TEXT NOT NULL DEFAULT 'sheep',
  coat_label TEXT NOT NULL DEFAULT '',
  crop_url TEXT NOT NULL DEFAULT '',
  embedding JSONB DEFAULT NULL,
  coat_signature JSONB NOT NULL DEFAULT '[]'::jsonb,
  seen_count INTEGER NOT NULL DEFAULT 1,
  notes TEXT NOT NULL DEFAULT '',
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.herd_animals ENABLE ROW LEVEL SECURITY;

GRANT ALL ON TABLE public.herd_animals TO anon, authenticated, service_role;

CREATE POLICY "Users can view their own herd animals"
  ON public.herd_animals FOR SELECT
  USING (auth.uid() = user_id);

CREATE POLICY "Users can insert their own herd animals"
  ON public.herd_animals FOR INSERT
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users can update their own herd animals"
  ON public.herd_animals FOR UPDATE
  USING (auth.uid() = user_id);

CREATE POLICY "Users can delete their own herd animals"
  ON public.herd_animals FOR DELETE
  USING (auth.uid() = user_id);

CREATE INDEX IF NOT EXISTS idx_herd_animals_user_species
  ON public.herd_animals (user_id, species, last_seen_at DESC);
