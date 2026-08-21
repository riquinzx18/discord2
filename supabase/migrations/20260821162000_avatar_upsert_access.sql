-- Storage upsert needs SELECT as well as INSERT/UPDATE. Avatars are intentionally
-- public profile assets, while write/delete policies remain owner-only.
create policy avatars_read_public on storage.objects
for select to public using (bucket_id = 'avatars');
