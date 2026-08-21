-- Reproducible RLS smoke test. It creates two temporary Auth users, exercises
-- owner/member/delegated flows, and deletes every test row before commit.
begin;

delete from auth.users where id in (
  '11111111-1111-4111-8111-111111111111'::uuid,
  '22222222-2222-4222-8222-222222222222'::uuid
);

insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at
) values
(
  '00000000-0000-0000-0000-000000000000', '11111111-1111-4111-8111-111111111111',
  'authenticated', 'authenticated', 'owner.integration@example.invalid', '', now(),
  '{"provider":"email","providers":["email"]}', '{"username":"OwnerTeste"}', now(), now()
),
(
  '00000000-0000-0000-0000-000000000000', '22222222-2222-4222-8222-222222222222',
  'authenticated', 'authenticated', 'member.integration@example.invalid', '', now(),
  '{"provider":"email","providers":["email"]}', '{"username":"MembroTeste"}', now(), now()
);

create temp table integration_state (
  server_id uuid,
  channel_id uuid,
  member_id uuid,
  delegated_role_id uuid,
  invite_code text
) on commit drop;
grant all on integration_state to authenticated;

set local role authenticated;
select set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);

insert into integration_state (server_id)
select id from public.create_server('Integração JanjaFDP');

update integration_state s set
  channel_id = (
    select c.id from public.channels c
    where c.server_id = s.server_id and c.type = 'text'
    order by c.position limit 1
  ),
  invite_code = (select srv.invite_code from public.servers srv where srv.id = s.server_id);

do $$
declare sid uuid := (select server_id from integration_state limit 1);
begin
  if (select count(*) from public.channels where server_id = sid) <> 2 then
    raise exception 'bootstrap did not create both channels';
  end if;
  if (select count(*) from public.roles where server_id = sid) <> 2 then
    raise exception 'bootstrap did not create both roles';
  end if;
  if not private.is_server_owner(sid, auth.uid()) then
    raise exception 'owner permission missing';
  end if;
end;
$$;

select set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
select public.join_server((select invite_code from integration_state limit 1));

update integration_state s set member_id = (
  select sm.id from public.server_members sm
  where sm.server_id = s.server_id
    and sm.user_id = '22222222-2222-4222-8222-222222222222'
);

do $$
declare sid uuid := (select server_id from integration_state limit 1);
begin
  begin
    perform public.create_role(sid, 'Não autorizado', '#ff0000', '{"can_manage_roles":true}'::jsonb);
    raise exception 'UNEXPECTED_ROLE_CREATION';
  exception when others then
    if sqlerrm = 'UNEXPECTED_ROLE_CREATION' then raise; end if;
  end;

  update public.servers set name = 'Ataque' where id = sid;
  if exists (select 1 from public.servers where id = sid and name = 'Ataque') then
    raise exception 'member changed server without permission';
  end if;

  delete from public.server_members
  where server_id = sid and user_id = '11111111-1111-4111-8111-111111111111';
  if not exists (
    select 1 from public.server_members
    where server_id = sid and user_id = '11111111-1111-4111-8111-111111111111'
  ) then
    raise exception 'member removed server owner';
  end if;
end;
$$;

select set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
update integration_state s set delegated_role_id = (
  select id from public.create_role(
    s.server_id, 'Criador de canais', '#23a55a', '{"can_manage_channels":true}'::jsonb
  )
);
select public.set_member_role(
  (select delegated_role_id from integration_state),
  (select member_id from integration_state),
  true
);

select set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
insert into public.channels (server_id, name, type, position)
values ((select server_id from integration_state), 'delegado', 'text', 20);
insert into public.messages (channel_id, user_id, content) values (
  (select channel_id from integration_state),
  '22222222-2222-4222-8222-222222222222',
  'mensagem persistente de teste'
);

do $$
declare
  sid uuid := (select server_id from integration_state limit 1);
  cid uuid := (select channel_id from integration_state limit 1);
begin
  if not private.has_permission(sid, auth.uid(), 'can_manage_channels') then
    raise exception 'delegated channel permission missing';
  end if;
  if private.has_permission(sid, auth.uid(), 'can_manage_roles') then
    raise exception 'member gained undelegated role permission';
  end if;
  if not private.can_access_realtime_topic('text:' || cid::text, auth.uid()) then
    raise exception 'member cannot access authorized realtime topic';
  end if;
  if private.can_access_realtime_topic('voice:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', auth.uid()) then
    raise exception 'member can access unrelated realtime topic';
  end if;
  if (select count(*) from public.messages where channel_id = cid) <> 1 then
    raise exception 'message persistence failed';
  end if;
end;
$$;

reset role;
delete from auth.users where id in (
  '11111111-1111-4111-8111-111111111111'::uuid,
  '22222222-2222-4222-8222-222222222222'::uuid
);

select jsonb_build_object(
  'schema_bootstrap', true,
  'rls_blocks_secondary_admin', true,
  'delegated_permissions_work', true,
  'messages_persist', true,
  'realtime_topic_auth', true,
  'test_rows_remaining', (
    select count(*) from public.profiles where id in (
      '11111111-1111-4111-8111-111111111111'::uuid,
      '22222222-2222-4222-8222-222222222222'::uuid
    )
  )
) as integration_result;

commit;
