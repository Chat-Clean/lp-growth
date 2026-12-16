-- Funis novos da Growth (reunião de 16/12/2026, card DEV-279).
--
-- 1. Progresso anônimo da LP: desde 14/12 o WhatsApp é a última pergunta e nada era salvo antes dela.
--    Cada etapa respondida passa a ser gravada em lp_forms_progresso, SEM telefone, só para a planilha
--    mostrar onde o lead para (e quem foi desqualificado e por quê). Nada daqui vai ao CRM nem à retomada.
-- 2. Link de redirecionamento (funil chatclean_lp_redirect): a página /confirmar grava só o número em
--    lp_forms_leads. Esse lead não recebe a nota nem os templates da LP: a IA da ChatClean faz a triagem e
--    registra o resultado por ia_redirect_registrar. Qualificado, a lp-forms-crm manda o lead ao webhook da
--    Growth (segredo REDIRECT_WEBHOOK_URL). Se a pessoa confirmou o número e não chamou no WhatsApp em
--    10 minutos, recebe o template de recepção (segredo TEMPLATE_REDIRECT).

-- ---------------------------------------------------------------- 1. Progresso anônimo
create table if not exists public.lp_forms_progresso (
  lead_id            text primary key,
  funil              text,
  stage              text not null default 'partial' check (stage in ('partial', 'disqualified')),
  last_step          text,
  step_number        integer,
  steps_total        integer,
  atendentes         text,
  cargo              text,
  empresa            text,
  segmento           text,
  principal_dor      text,
  motivo             text,
  tempo_formulario_s integer,
  attribution        jsonb,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  planilha_estado    text,
  planilha_enviado_em timestamptz,
  planilha_tentativas integer not null default 0,
  planilha_erro      text
);
alter table public.lp_forms_progresso enable row level security;
revoke all on public.lp_forms_progresso from anon, authenticated;

-- Chamado pela LP com a chave pública, a cada etapa respondida antes do WhatsApp.
create or replace function public.lp_forms_salvar_progresso(p jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_lead_id text := left(coalesce(p->>'lead_id', ''), 40);
  v_stage   text := case when p->>'stage' = 'disqualified' then 'disqualified' else 'partial' end;
begin
  if v_lead_id !~ '^CC-[A-Z0-9]{4,20}$' then
    raise exception 'lead_id invalido';
  end if;
  insert into public.lp_forms_progresso as g (
    lead_id, funil, stage, last_step, step_number, steps_total,
    atendentes, cargo, empresa, segmento, principal_dor, motivo, tempo_formulario_s, attribution
  ) values (
    v_lead_id,
    nullif(left(coalesce(p->>'funnel', p->>'funil', ''), 60), ''),
    v_stage,
    nullif(left(p->>'last_step', 60), ''),
    nullif(p->>'step_number', '')::integer,
    nullif(p->>'steps_total', '')::integer,
    nullif(left(p->>'atendentes', 40), ''),
    nullif(left(p->>'cargo', 40), ''),
    nullif(left(trim(p->>'empresa'), 120), ''),
    nullif(left(p->>'segmento', 40), ''),
    nullif(left(p->>'principal_dor', 60), ''),
    nullif(left(p->>'motivo', 40), ''),
    nullif(p->>'tempo_formulario_s', '')::integer,
    p->'attribution'
  )
  on conflict (lead_id) do update set
    funil              = coalesce(excluded.funil, g.funil),
    -- desqualificado não volta a parcial
    stage              = case when g.stage = 'disqualified' then 'disqualified' else excluded.stage end,
    last_step          = excluded.last_step,
    step_number        = excluded.step_number,
    steps_total        = coalesce(excluded.steps_total, g.steps_total),
    atendentes         = coalesce(excluded.atendentes, g.atendentes),
    cargo              = coalesce(excluded.cargo, g.cargo),
    empresa            = coalesce(excluded.empresa, g.empresa),
    segmento           = coalesce(excluded.segmento, g.segmento),
    principal_dor      = coalesce(excluded.principal_dor, g.principal_dor),
    motivo             = coalesce(excluded.motivo, g.motivo),
    tempo_formulario_s = coalesce(excluded.tempo_formulario_s, g.tempo_formulario_s),
    attribution        = coalesce(g.attribution, excluded.attribution),
    updated_at         = now();
end;
$$;
revoke all on function public.lp_forms_salvar_progresso(jsonb) from public;
grant execute on function public.lp_forms_salvar_progresso(jsonb) to anon, authenticated, service_role;

-- Fila da planilha: muda de etapa ou de estágio = linha atualizada. Quem terminou o formulário já tem a
-- linha de lp_forms_leads com o mesmo lead_id, então sai daqui.
create or replace view public.lp_forms_progresso_planilha_pendentes as
select g.*
  from public.lp_forms_progresso g
 where g.planilha_tentativas < 5
   and g.planilha_estado is distinct from (g.stage || '|' || coalesce(g.last_step, ''))
   and not exists (select 1 from public.lp_forms_leads l where l.lead_id = g.lead_id)
 order by g.updated_at
 limit 50;

-- ---------------------------------------------------------------- 2. Link de redirecionamento
alter table public.lp_forms_leads
  add column if not exists conversa_iniciada_em         timestamptz,
  add column if not exists qualificado                  boolean,
  add column if not exists motivo_desqualificacao       text,
  add column if not exists resumo_ia                    text,
  add column if not exists redirect_template_enviado_em timestamptz,
  add column if not exists redirect_template_tentativas integer not null default 0,
  add column if not exists redirect_template_erro       text,
  add column if not exists redirect_webhook_enviado_em  timestamptz,
  add column if not exists redirect_webhook_tentativas  integer not null default 0,
  add column if not exists redirect_webhook_erro        text;

-- As filas da LP (nota, templates e etiqueta) deixam o redirecionamento de fora: quem cuida dele é a IA.
create or replace view public.lp_forms_leads_pendentes as
select lead_id, stage, last_step, steps_total, whatsapp, nome, email, atendentes, volume_atendimentos, segmento,
       principal_dor, visitor_id, event_id, attribution, first_touch, fbp, fbc, page_url, user_agent, created_at,
       updated_at, completed_at, crm_partial_sent_at, crm_complete_sent_at, crm_attempts, crm_last_error,
       crm_etiqueta_at, crm_etiqueta_tentativas, crm_etiqueta_erro, empresa, funil, lp_variant, cargo,
       case when stage = 'complete' then 'complete' else 'partial' end as tipo_envio
  from public.lp_forms_leads l
 where crm_attempts < 5
   and coalesce(funil, '') <> 'chatclean_lp_redirect'
   and ((stage = 'complete' and crm_complete_sent_at is null)
     or (stage = 'partial' and crm_partial_sent_at is null and updated_at < now() - interval '5 minutes'))
 order by updated_at;

create or replace view public.lp_forms_leads_etiquetar as
select lead_id, stage, last_step, steps_total, whatsapp, nome, email, atendentes, volume_atendimentos, segmento,
       principal_dor, visitor_id, event_id, attribution, first_touch, fbp, fbc, page_url, user_agent, created_at,
       updated_at, completed_at, crm_partial_sent_at, crm_complete_sent_at, crm_attempts, crm_last_error,
       crm_etiqueta_at, crm_etiqueta_tentativas, crm_etiqueta_erro, empresa, funil, lp_variant, cargo
  from public.lp_forms_leads l
 where (crm_partial_sent_at is not null or crm_complete_sent_at is not null)
   and crm_etiqueta_at is null and crm_etiqueta_tentativas < 5
   and coalesce(funil, '') <> 'chatclean_lp_redirect'
 order by updated_at;

-- A fila da planilha e do webhook atual passa a levar as colunas novas (qualificação feita pela IA).
create or replace view public.lp_forms_leads_nyxelfy_pendentes as
select lead_id, stage, last_step, steps_total, whatsapp, nome, email, atendentes, volume_atendimentos, segmento,
       principal_dor, visitor_id, event_id, attribution, first_touch, fbp, fbc, page_url, user_agent, created_at,
       updated_at, completed_at, crm_partial_sent_at, crm_complete_sent_at, crm_attempts, crm_last_error,
       crm_etiqueta_at, crm_etiqueta_tentativas, crm_etiqueta_erro, empresa, funil, lp_variant, cargo,
       nyxelfy_estado, nyxelfy_enviado_em, nyxelfy_tentativas, nyxelfy_erro,
       conversa_iniciada_em, qualificado, motivo_desqualificacao, resumo_ia
  from public.lp_forms_leads
 where nyxelfy_tentativas < 5
   and nyxelfy_estado is distinct from (stage || '|' || regexp_replace(coalesce(last_step, ''), '_digitando$', ''))
 order by updated_at
 limit 50;

-- Confirmou o número e não chamou no WhatsApp em 10 minutos: template de recepção (uma vez, até 2 dias).
create or replace view public.lp_forms_redirect_template_pendentes as
select *
  from public.lp_forms_leads
 where funil = 'chatclean_lp_redirect'
   and stage = 'partial'
   and conversa_iniciada_em is null
   and redirect_template_enviado_em is null
   and redirect_template_tentativas < 5
   and created_at < now() - interval '10 minutes'
   and created_at > now() - interval '2 days'
 order by created_at
 limit 20;

-- Qualificado pela IA: vai ao webhook da Growth, que distribui entre os vendedores.
create or replace view public.lp_forms_redirect_webhook_pendentes as
select *
  from public.lp_forms_leads
 where funil = 'chatclean_lp_redirect'
   and stage = 'complete'
   and qualificado is true
   and redirect_webhook_enviado_em is null
   and redirect_webhook_tentativas < 5
 order by completed_at
 limit 20;

revoke all on public.lp_forms_progresso_planilha_pendentes, public.lp_forms_redirect_template_pendentes,
              public.lp_forms_redirect_webhook_pendentes from anon, authenticated;

-- IA da ChatClean (só service_role): registra a chegada e o resultado da triagem do lead do redirecionamento.
--   p_evento 'chegou'         -> marca conversa_iniciada_em (o template de recepção não sai mais)
--   p_evento 'qualificado'    -> grava as respostas, stage complete, qualificado = true
--   p_evento 'desqualificado' -> grava as respostas, stage disqualified, qualificado = false, motivo
-- Sem linha da página (a pessoa digitou outro número), 'qualificado' e 'desqualificado' criam a linha.
-- Devolve o lead_id ou null.
create or replace function public.ia_redirect_registrar(p_whatsapp text, p_evento text, p_dados jsonb default '{}'::jsonb)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_nucleo  text := public.ia_nucleo_whatsapp(p_whatsapp);
  v_digitos text := regexp_replace(coalesce(p_whatsapp, ''), '\D', '', 'g');
  v_lead_id text;
  v_dados   jsonb := coalesce(p_dados, '{}'::jsonb);
begin
  if length(v_nucleo) < 12 or p_evento not in ('chegou', 'qualificado', 'desqualificado') then
    return null;
  end if;

  select lead_id into v_lead_id
    from public.lp_forms_leads
   where funil = 'chatclean_lp_redirect'
     and public.ia_nucleo_whatsapp(whatsapp) = v_nucleo
     and created_at > now() - interval '30 days'
   order by created_at desc
   limit 1;

  if p_evento = 'chegou' then
    update public.lp_forms_leads
       set conversa_iniciada_em = coalesce(conversa_iniciada_em, now())
     where lead_id = v_lead_id;
    return v_lead_id;
  end if;

  if v_lead_id is null then
    v_lead_id := 'CC-IA' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 10));
    insert into public.lp_forms_leads (lead_id, stage, last_step, whatsapp, funil, conversa_iniciada_em, page_url)
    values (v_lead_id, 'partial', 'numero', '+' || v_digitos, 'chatclean_lp_redirect', now(), 'whatsapp (sem a página)');
  end if;

  update public.lp_forms_leads set
    stage                  = case when p_evento = 'qualificado' then 'complete' else 'disqualified' end,
    last_step              = case when p_evento = 'qualificado' then 'ia_qualificou' else 'ia_desqualificou' end,
    qualificado            = (p_evento = 'qualificado'),
    motivo_desqualificacao = case when p_evento = 'desqualificado' then nullif(left(v_dados->>'motivo', 60), '') end,
    nome                   = coalesce(nullif(left(v_dados->>'nome', 120), ''), nome),
    empresa                = coalesce(nullif(left(v_dados->>'empresa', 120), ''), empresa),
    cargo                  = coalesce(nullif(left(v_dados->>'cargo', 40), ''), cargo),
    atendentes             = coalesce(nullif(left(v_dados->>'atendentes', 40), ''), atendentes),
    segmento               = coalesce(nullif(left(v_dados->>'segmento', 60), ''), segmento),
    principal_dor          = coalesce(nullif(left(v_dados->>'principal_dor', 120), ''), principal_dor),
    resumo_ia              = coalesce(nullif(left(v_dados->>'resumo', 1500), ''), resumo_ia),
    conversa_iniciada_em   = coalesce(conversa_iniciada_em, now()),
    completed_at           = case when p_evento = 'qualificado' then coalesce(completed_at, now()) else completed_at end,
    updated_at             = now()
  where lead_id = v_lead_id
    and stage <> 'complete'; -- qualificado uma vez, não volta atrás nem reenvia
  return v_lead_id;
end;
$$;
revoke all on function public.ia_redirect_registrar(text, text, jsonb) from public, anon, authenticated;
grant execute on function public.ia_redirect_registrar(text, text, jsonb) to service_role;
