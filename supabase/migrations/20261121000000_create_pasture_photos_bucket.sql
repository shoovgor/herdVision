-- Migration: Create pasture_photos storage bucket and RLS policies

-- 1. Create storage bucket for pasture photos
INSERT INTO storage.buckets (id, name, public)
VALUES ('pasture_photos', 'pasture_photos', true)
ON CONFLICT (id) DO UPDATE SET public = true;

-- 2. Storage RLS policies
-- Anyone can view photos
CREATE POLICY "Public pasture photos access"
  ON storage.objects FOR SELECT
  USING (bucket_id = 'pasture_photos');

-- Authenticated users can upload photos
CREATE POLICY "Authenticated users can upload pasture photos"
  ON storage.objects FOR INSERT
  WITH CHECK (
    bucket_id = 'pasture_photos'
    AND auth.role() = 'authenticated'
  );

-- Users can delete their own uploaded photos
CREATE POLICY "Users can delete their own pasture photos"
  ON storage.objects FOR DELETE
  USING (
    bucket_id = 'pasture_photos'
    AND auth.uid()::text = (storage.foldername(name))[1]
  );
