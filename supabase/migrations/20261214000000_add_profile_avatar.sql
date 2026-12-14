-- Migration: Add avatar_url to profiles for herder profile avatars

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS avatar_url TEXT NOT NULL DEFAULT '';
