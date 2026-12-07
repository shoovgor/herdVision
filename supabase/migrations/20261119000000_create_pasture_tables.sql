-- Migration: Create profiles and pasture_records tables with RLS and indexes

-- 1. Create profiles table
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  name TEXT DEFAULT '',
  region TEXT DEFAULT '',
  phone TEXT DEFAULT '',
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- Enable RLS on profiles
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

-- Grant table access to standard PostgREST roles (RLS enforces user boundaries)
GRANT ALL ON TABLE public.profiles TO anon, authenticated, service_role;

-- Profiles policies
CREATE POLICY "Users can view their own profile"
  ON public.profiles FOR SELECT
  USING (auth.uid() = id);

CREATE POLICY "Users can insert their own profile"
  ON public.profiles FOR INSERT
  WITH CHECK (auth.uid() = id);

CREATE POLICY "Users can update their own profile"
  ON public.profiles FOR UPDATE
  USING (auth.uid() = id);

-- 2. Create pasture_records table
CREATE TABLE IF NOT EXISTS public.pasture_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  total INTEGER NOT NULL DEFAULT 0,
  animals JSONB NOT NULL DEFAULT '[]'::jsonb,
  notes TEXT DEFAULT '',
  photo_url TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Enable RLS on pasture_records
ALTER TABLE public.pasture_records ENABLE ROW LEVEL SECURITY;

-- Grant table access to standard PostgREST roles (RLS enforces user boundaries)
GRANT ALL ON TABLE public.pasture_records TO anon, authenticated, service_role;

-- Pasture records policies
CREATE POLICY "Users can view their own records"
  ON public.pasture_records FOR SELECT
  USING (auth.uid() = user_id);

CREATE POLICY "Users can insert their own records"
  ON public.pasture_records FOR INSERT
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users can delete their own records"
  ON public.pasture_records FOR DELETE
  USING (auth.uid() = user_id);

-- 3. Indexes (optimized for herder record queries)
CREATE INDEX IF NOT EXISTS idx_pasture_records_user_created
  ON public.pasture_records (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_pasture_records_created_at
  ON public.pasture_records (created_at DESC);

-- 4. Trigger to automatically create a profile row when a new user signs up
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO public.profiles (id, name)
  VALUES (new.id, COALESCE(new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'name', ''))
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();
