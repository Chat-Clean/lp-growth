-- LP Forms ChatClean: colunas empresa, funil e lp_variant (card DEV-214).
-- Migração ADITIVA: três colunas novas em lp_forms_leads, a função de gravação passa a preenchê-las
-- e as duas views da automação são recriadas para expor as colunas novas (elas usam l.*, que é fixado
-- na criação da view). Nada é apagado.
--
-- Antes desta migração as LPs davam um jeito de guardar a empresa:
--   LP principal (js/app.js):   nome = "João Silva · Empresa: Loja X"
--   LP Black (black/index.html): attribution = { ..., lp: 'black_november', empresa: 'Loja X' }
-- O backfill no fim tira a empresa desses lugares e põe na coluna nova.

begin;

alter table public.lp_forms_leads
  add column if not exists empresa    text,   -- "Qual é o nome da sua empresa?"
  add column if not exists funil      text,   -- CC_CONFIG.funnel da LP: chatclean_lp_quiz (principal) ou chatclean_lp_black
  add column if not exists lp_variant text;   -- variante da LP (ex.: black_november); vazio na LP principal

-- Gravação pelo site: igual à anterior, mais empresa, funil e lp_variant.
create or replace function public.lp_forms_salvar_lead(p_lead jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_lead_id  text := left(coalesce(p_lead->>'lead_id', ''), 40);
  v_whatsapp text := coalesce(p_lead->>'whatsapp', '');
  v_stage    text := case when p_lead->>'stage' = 'complete' then 'complete' else 'partial' end;
  v_nome     text := coalesce(p_lead->>'nome', '');
  v_empresa  text := nullif(trim(coalesce(p_lead->>'empresa', p_lead->'attribution'->>'empresa', '')), '');
  v_variant  text := nullif(left(coalesce(p_lead->>'lp_variant', p_lead->'attribution'->>'lp', ''), 40), '');
  v_funil    text := nullif(left(coalesce(p_lead->>'funnel', p_lead->>'funil', ''), 60), '');
begin
  if v_lead_id !~ '^CC-[A-Z0-9]{4,20}$' then
    raise exception 'lead_id invalido';
  end if;
  if v_whatsapp !~ '^\+55[1-9][0-9]{9,10}$' then
    raise exception 'whatsapp invalido';
  end if;

  -- Versões antigas da LP principal (ainda em cache no navegador) mandam "Nome · Empresa: X" no nome.
  if position(' · Empresa: ' in v_nome) > 0 then
    v_empresa := coalesce(v_empresa, nullif(trim(split_part(v_nome, ' · Empresa: ', 2)), ''));
    v_nome    := split_part(v_nome, ' · Empresa: ', 1);
  end if;
  -- Sem funil no payload (LP principal antiga): deduz pela variante.
  v_funil := coalesce(v_funil, case when v_variant = 'black_november' then 'chatclean_lp_black' else 'chatclean_lp_quiz' end);

  insert into public.lp_forms_leads as l (
    lead_id, stage, last_step, steps_total,
    whatsapp, nome, empresa, email, atendentes, volume_atendimentos, segmento, principal_dor,
    funil, lp_variant,
    visitor_id, event_id, attribution, first_touch, fbp, fbc, page_url, user_agent,
    completed_at
  ) values (
    v_lead_id, v_stage, left(p_lead->>'last_step', 60), nullif(p_lead->>'steps_total', '')::integer,
    v_whatsapp,
    nullif(left(v_nome, 120), ''),
    left(v_empresa, 120),
    nullif(left(lower(p_lead->>'email'), 160), ''),
    nullif(left(p_lead->>'atendentes', 40), ''),
    nullif(left(p_lead->>'volume_atendimentos', 40), ''),
    nullif(left(p_lead->>'segmento', 40), ''),
    nullif(left(p_lead->>'principal_dor', 60), ''),
    v_funil, v_variant,
    left(p_lead->>'visitor_id', 60), left(p_lead->>'event_id', 60),
    p_lead->'attribution', p_lead->'first_touch',
    left(p_lead->>'fbp', 200), left(p_lead->>'fbc', 300),
    left(p_lead->>'page_url', 1000), left(p_lead->>'user_agent', 400),
    case when v_stage = 'complete' then now() end
  )
  on conflict (lead_id) do update set
    -- um lead completo nunca volta a ser parcial
    stage               = case when l.stage = 'complete' then 'complete' else excluded.stage end,
    last_step           = excluded.last_step,
    steps_total         = coalesce(excluded.steps_total, l.steps_total),
    whatsapp            = excluded.whatsapp,
    nome                = coalesce(excluded.nome, l.nome),
    empresa             = coalesce(excluded.empresa, l.empresa),
    email               = coalesce(excluded.email, l.email),
    atendentes          = coalesce(excluded.atendentes, l.atendentes),
    volume_atendimentos = coalesce(excluded.volume_atendimentos, l.volume_atendimentos),
    segmento            = coalesce(excluded.segmento, l.segmento),
    principal_dor       = coalesce(excluded.principal_dor, l.principal_dor),
    funil               = coalesce(excluded.funil, l.funil),
    lp_variant          = coalesce(excluded.lp_variant, l.lp_variant),
    event_id            = coalesce(nullif(excluded.event_id, ''), l.event_id),
    fbp                 = coalesce(nullif(excluded.fbp, ''), l.fbp),
    fbc                 = coalesce(nullif(excluded.fbc, ''), l.fbc),
    page_url            = excluded.page_url,
    updated_at          = now(),
    completed_at        = coalesce(l.completed_at, excluded.completed_at);
end;
$$;

revoke all on function public.lp_forms_salvar_lead(jsonb) from public;
grant execute on function public.lp_forms_salvar_lead(jsonb) to anon, authenticated;

-- Views da automação: recriadas iguais às anteriores para que o l.* inclua as colunas novas.
drop view if exists public.lp_forms_leads_pendentes;
create view public.lp_forms_leads_pendentes
with (security_invoker = true) as
select
  l.*,
  case when l.stage = 'complete' then 'complete' else 'partial' end as tipo_envio
from public.lp_forms_leads l
where l.crm_attempts < 5
  and (
    (l.stage = 'complete' and l.crm_complete_sent_at is null)
    or (l.stage = 'partial' and l.crm_partial_sent_at is null and l.updated_at < now() - interval '5 minutes')
  )
order by l.updated_at;

drop view if exists public.lp_forms_leads_etiquetar;
create view public.lp_forms_leads_etiquetar
with (security_invoker = true) as
select l.*
from public.lp_forms_leads l
where (l.crm_partial_sent_at is not null or l.crm_complete_sent_at is not null)
  and l.crm_etiqueta_at is null
  and l.crm_etiqueta_tentativas < 5
order by l.updated_at;

revoke all on public.lp_forms_leads_etiquetar from anon, authenticated;

-- Backfill dos leads que já existiam (sem mexer em updated_at, para não reabrir a fila de parciais).
update public.lp_forms_leads
   set empresa = coalesce(empresa, nullif(trim(split_part(nome, ' · Empresa: ', 2)), '')),
       nome    = split_part(nome, ' · Empresa: ', 1)
 where position(' · Empresa: ' in nome) > 0;

update public.lp_forms_leads
   set empresa = coalesce(empresa, nullif(trim(attribution->>'empresa'), ''))
 where attribution ? 'empresa';

update public.lp_forms_leads
   set lp_variant = coalesce(lp_variant, nullif(attribution->>'lp', '')),
       funil      = coalesce(funil, case when attribution->>'lp' = 'black_november' or page_url ilike '%/black%'
                                         then 'chatclean_lp_black' else 'chatclean_lp_quiz' end)
 where funil is null or lp_variant is null;

commit;
