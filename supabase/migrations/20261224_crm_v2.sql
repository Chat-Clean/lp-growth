-- Migração da automação da LP para a plataforma nova (chat.chatclean.com.br), 24/12/2026.
-- Só acrescenta: nada do que a versão da beta usa muda.

-- Controle do envio. A API nova não tem externalKey, então cada passo feito (nota, template) fica gravado
-- para uma nova tentativa não repetir mensagem.
alter table public.lp_forms_leads
  add column if not exists crm_conversa_id bigint,
  add column if not exists crm_passos      jsonb not null default '{}'::jsonb,
  add column if not exists crm_vendedor_id integer,
  add column if not exists crm_entregue_em timestamptz;
alter table public.ig_forms_leads
  add column if not exists crm_conversa_id bigint,
  add column if not exists crm_passos      jsonb not null default '{}'::jsonb,
  add column if not exists crm_vendedor_id integer,
  add column if not exists crm_entregue_em timestamptz;

-- Rodízio do Comercial. Um lugar só para a lp-forms-crm e a IA: o mesmo telefone cai sempre com o mesmo vendedor.
create table if not exists public.crm_rodizio (
  nucleo       text primary key,
  vendedor_id  integer not null,
  origem       text,
  atribuido_em timestamptz not null default clock_timestamp()
);
alter table public.crm_rodizio enable row level security;
revoke all on public.crm_rodizio from anon, authenticated;

create or replace function public.crm_vendedor_da_vez(p_whatsapp text, p_vendedores integer[], p_origem text default null)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_nucleo text := public.ia_nucleo_whatsapp(p_whatsapp);
  v_id     integer;
begin
  if length(v_nucleo) < 12 or coalesce(array_length(p_vendedores, 1), 0) = 0 then
    return null;
  end if;
  -- Um de cada vez: duas chamadas juntas não pegam a mesma vez.
  perform pg_advisory_xact_lock(hashtext('crm_rodizio'));

  select vendedor_id into v_id from public.crm_rodizio
   where nucleo = v_nucleo and vendedor_id = any(p_vendedores)
     and atribuido_em > now() - interval '30 days';
  if v_id is not null then
    return v_id;
  end if;

  -- Quem está há mais tempo sem receber neste grupo (completo, parcial, meta, sem-formulario); empate segue a ordem configurada.
  select v.id into v_id
    from unnest(p_vendedores) with ordinality as v(id, ordem)
    left join (select vendedor_id, max(atribuido_em) as ultimo from public.crm_rodizio
                where origem is not distinct from p_origem group by 1) r on r.vendedor_id = v.id
   order by r.ultimo asc nulls first, v.ordem
   limit 1;

  insert into public.crm_rodizio (nucleo, vendedor_id, origem) values (v_nucleo, v_id, p_origem)
  on conflict (nucleo) do update
    set vendedor_id = excluded.vendedor_id, origem = excluded.origem, atribuido_em = clock_timestamp();
  return v_id;
end;
$$;
revoke all on function public.crm_vendedor_da_vez(text, integer[], text) from public, anon, authenticated;
grant execute on function public.crm_vendedor_da_vez(text, integer[], text) to service_role;
