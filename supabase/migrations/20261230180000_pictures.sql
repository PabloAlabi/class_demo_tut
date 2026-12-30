-- Pictures in lesson notes. Each person has a private folder, named after their account, that only they can reach.
-- A picture's name is a fingerprint of its contents, so it never changes and nothing needs to overwrite it.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('pictures', 'pictures', false, 5242880, array['image/jpeg', 'image/png', 'image/gif', 'image/webp']);

create policy "see your own pictures" on storage.objects for select to authenticated
  using (bucket_id = 'pictures' and (storage.foldername(name))[1] = (select auth.uid())::text and (select private.my_role()) is not null);
create policy "add your own pictures" on storage.objects for insert to authenticated
  with check (bucket_id = 'pictures' and (storage.foldername(name))[1] = (select auth.uid())::text and (select private.my_role()) is not null);
create policy "remove your own pictures" on storage.objects for delete to authenticated
  using (bucket_id = 'pictures' and (storage.foldername(name))[1] = (select auth.uid())::text and (select private.my_role()) is not null);
