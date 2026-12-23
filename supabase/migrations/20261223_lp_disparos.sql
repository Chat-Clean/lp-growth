-- LP de disparos (forms.chatclean.com.br/disparos, funil chatclean_lp_disparos), 23/12/2026.
-- Migração ADITIVA: a LP principal e a Black continuam gravando do mesmo jeito.
--
-- - lp_forms_leads ganha as duas perguntas próprias desta LP:
--     tamanho_base      ate_500, 500_2000, 2000_10000, 10000+, nao_sei
--     objetivo_disparo  reativar, promocao, orcamento, avisos
-- - lp_forms_salvar_lead grava as duas (o resto da função é o de 20261202).
-- - lp_forms_leads_pendentes entrega o funil e a dor deste lead já por extenso: a lp-forms-crm mostra o texto
--   que não conhece como veio, então a nota do CRM sai completa sem republicar a função.
-- - ia_lead_formulario devolve base e objetivo para a IA comercial (spec 0015 do iachatclean).

alter table public.lp_forms_leads
  add column if not exists tamanho_base     text,  -- "Quantos contatos de clientes a sua empresa tem hoje?"
  add column if not exists objetivo_disparo text;  -- "O que você quer fazer primeiro com os disparos?"

create or replace function public.lp_forms_salvar_lead(p_lead jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_lead_id  text := left(coalesce(p_lead->>'lead_id', ''), 40);
  v_whatsapp text := coalesce(p_lead->>'whatsapp', '');
  v_stage    text := case p_lead->>'stage'
                       when 'complete' then 'complete'
                       when 'disqualified' then 'disqualified'
                       else 'partial' end;
  v_nome     text := coalesce(p_lead->>'nome', '');
  v_empresa  text := nullif(trim(coalesce(p_lead->>'empresa', p_lead->'attribution'->>'empresa', '')), '');
  v_variant  text := nullif(left(coalesce(p_lead->>'lp_variant', p_lead->'attribution'->>'lp', ''), 40), '');
  v_funil    text := nullif(left(coalesce(p_lead->>'funnel', p_lead->>'funil', ''), 60), '');
  v_cargo    text := nullif(trim(coalesce(p_lead->>'cargo', '')), '');
begin
  if v_lead_id !~ '^CC-[A-Z0-9]{4,20}$' then
    raise exception 'lead_id invalido';
  end if;
  if v_whatsapp !~ '^\+55[1-9][0-9]{9,10}$' then
    raise exception 'whatsapp invalido';
  end if;
  -- Cargo fora da lista (LP antiga ou payload alterado) não derruba a gravação: fica vazio.
  if v_cargo is not null and v_cargo not in ('dono_socio', 'gestor', 'atendente_vendedor', 'autonomo', 'sem_empresa') then
    v_cargo := null;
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
    whatsapp, nome, empresa, cargo, email, atendentes, volume_atendimentos, segmento, principal_dor,
    tamanho_base, objetivo_disparo,
    funil, lp_variant,
    visitor_id, event_id, attribution, first_touch, fbp, fbc, page_url, user_agent,
    completed_at
  ) values (
    v_lead_id, v_stage, left(p_lead->>'last_step', 60), nullif(p_lead->>'steps_total', '')::integer,
    v_whatsapp,
    nullif(left(v_nome, 120), ''),
    left(v_empresa, 120),
    v_cargo,
    nullif(left(lower(p_lead->>'email'), 160), ''),
    nullif(left(p_lead->>'atendentes', 40), ''),
    nullif(left(p_lead->>'volume_atendimentos', 40), ''),
    nullif(left(p_lead->>'segmento', 40), ''),
    nullif(left(p_lead->>'principal_dor', 60), ''),
    nullif(left(p_lead->>'tamanho_base', 40), ''),
    nullif(left(p_lead->>'objetivo_disparo', 40), ''),
    v_funil, v_variant,
    left(p_lead->>'visitor_id', 60), left(p_lead->>'event_id', 60),
    p_lead->'attribution', p_lead->'first_touch',
    left(p_lead->>'fbp', 200), left(p_lead->>'fbc', 300),
    left(p_lead->>'page_url', 1000), left(p_lead->>'user_agent', 400),
    case when v_stage = 'complete' then now() end
  )
  on conflict (lead_id) do update set
    -- completo nunca volta a ser parcial; desqualificado também não
    stage               = case
                            when l.stage = 'complete' then 'complete'
                            when l.stage = 'disqualified' and excluded.stage = 'partial' then 'disqualified'
                            else excluded.stage
                          end,
    last_step           = excluded.last_step,
    steps_total         = coalesce(excluded.steps_total, l.steps_total),
    whatsapp            = excluded.whatsapp,
    nome                = coalesce(excluded.nome, l.nome),
    empresa             = coalesce(excluded.empresa, l.empresa),
    cargo               = coalesce(excluded.cargo, l.cargo),
    email               = coalesce(excluded.email, l.email),
    atendentes          = coalesce(excluded.atendentes, l.atendentes),
    volume_atendimentos = coalesce(excluded.volume_atendimentos, l.volume_atendimentos),
    segmento            = coalesce(excluded.segmento, l.segmento),
    principal_dor       = coalesce(excluded.principal_dor, l.principal_dor),
    tamanho_base        = coalesce(excluded.tamanho_base, l.tamanho_base),
    objetivo_disparo    = coalesce(excluded.objetivo_disparo, l.objetivo_disparo),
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

-- Fila do CRM: mesmo filtro e mesmas colunas de 20261216.
create or replace view public.lp_forms_leads_pendentes
with (security_invoker = true) as
select lead_id, stage, last_step, steps_total, whatsapp, nome, email, atendentes, volume_atendimentos, segmento,
       case when funil = 'chatclean_lp_disparos' then
         'Fazer disparos para a base de clientes'
         || coalesce('. Base: ' || case tamanho_base
              when 'ate_500' then 'até 500 contatos' when '500_2000' then '500 a 2 mil contatos'
              when '2000_10000' then '2 mil a 10 mil contatos' when '10000+' then 'mais de 10 mil contatos'
              when 'nao_sei' then 'não sabe dizer' else tamanho_base end, '')
         || coalesce('. Objetivo: ' || case objetivo_disparo
              when 'reativar' then 'trazer de volta quem parou de comprar'
              when 'promocao' then 'divulgar promoções e lançamentos'
              when 'orcamento' then 'retomar orçamentos que não fecharam'
              when 'avisos' then 'avisar e lembrar clientes' else objetivo_disparo end, '')
       else principal_dor end as principal_dor,
       visitor_id, event_id, attribution, first_touch, fbp, fbc, page_url, user_agent,
       created_at, updated_at, completed_at, crm_partial_sent_at, crm_complete_sent_at, crm_attempts, crm_last_error,
       crm_etiqueta_at, crm_etiqueta_tentativas, crm_etiqueta_erro, empresa,
       case when funil = 'chatclean_lp_disparos' then 'LP de disparos (forms.chatclean.com.br/disparos)' else funil end as funil,
       lp_variant, cargo,
       case when stage = 'complete' then 'complete' else 'partial' end as tipo_envio
  from public.lp_forms_leads l
 where crm_attempts < 5
   and coalesce(funil, '') <> 'chatclean_lp_redirect'
   and ((stage = 'complete' and crm_complete_sent_at is null)
     or (stage = 'partial' and crm_partial_sent_at is null and updated_at < now() - interval '5 minutes'))
 order by updated_at;

create or replace function public.ia_lead_formulario(p_whatsapp text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_nucleo text := public.ia_nucleo_whatsapp(p_whatsapp);
  v_lp     public.lp_forms_leads%rowtype;
  v_ig     public.ig_forms_leads%rowtype;
begin
  if length(v_nucleo) < 12 then
    return null;
  end if;

  select * into v_lp
    from public.lp_forms_leads
   where public.ia_nucleo_whatsapp(whatsapp) = v_nucleo
     and updated_at > now() - interval '30 days'
   order by updated_at desc
   limit 1;

  select * into v_ig
    from public.ig_forms_leads
   where public.ia_nucleo_whatsapp(whatsapp) = v_nucleo
     and created_at > now() - interval '30 days'
   order by created_at desc
   limit 1;

  if v_lp.lead_id is not null
     and (v_ig.leadgen_id is null or v_lp.updated_at >= v_ig.created_at) then
    return jsonb_strip_nulls(jsonb_build_object(
      'fonte',      'lp',
      'funil',      v_lp.funil,
      'stage',      v_lp.stage,
      'completo',   v_lp.completed_at is not null,
      'nome',       v_lp.nome,
      'empresa',    v_lp.empresa,
      'cargo',      v_lp.cargo,
      'atendentes', v_lp.atendentes,
      'volume',     v_lp.volume_atendimentos,
      'segmento',   v_lp.segmento,
      'dor',        v_lp.principal_dor,
      'base',       v_lp.tamanho_base,
      'objetivo',   v_lp.objetivo_disparo,
      'quando',     v_lp.updated_at
    ));
  end if;

  if v_ig.leadgen_id is not null then
    return jsonb_strip_nulls(jsonb_build_object(
      'fonte',     'meta',
      'completo',  true,
      'nome',      v_ig.nome,
      'formulario', v_ig.form_nome,
      'respostas', v_ig.respostas - 'email' - 'e-mail' - 'phone_number' - 'telefone' - 'whatsapp' - 'full_name' - 'nome',
      'quando',    v_ig.created_at
    ));
  end if;

  return null;
end;
$$;

revoke all on function public.ia_lead_formulario(text) from public, anon, authenticated;
grant execute on function public.ia_lead_formulario(text) to service_role;

-- Autoteste: se algo falhar aqui, a migração inteira é desfeita. As linhas de teste são descartadas no fim do bloco.
do $t$
declare r record; j jsonb;
begin
  begin
    perform public.lp_forms_salvar_lead('{"lead_id":"CC-AUTOTESTE1","stage":"partial","last_step":"contato","steps_total":7,"whatsapp":"+5511900000001","nome":"Teste","empresa":"Loja","cargo":"gestor","atendentes":"2-5","principal_dor":"disparo_base","tamanho_base":"2000_10000","objetivo_disparo":"reativar","funnel":"chatclean_lp_disparos"}');
    perform public.lp_forms_salvar_lead('{"lead_id":"CC-AUTOTESTE1","stage":"complete","last_step":"segmento","whatsapp":"+5511900000001","segmento":"varejo","funnel":"chatclean_lp_disparos"}');
    perform public.lp_forms_salvar_lead('{"lead_id":"CC-AUTOTESTE2","stage":"complete","last_step":"segmento","whatsapp":"+5511900000002","principal_dor":"api_oficial","funnel":"chatclean_lp_quiz"}');
    select * into strict r from public.lp_forms_leads_pendentes where lead_id = 'CC-AUTOTESTE1';
    if r.tipo_envio <> 'complete' or r.funil not like 'LP de disparos%'
       or r.principal_dor <> 'Fazer disparos para a base de clientes. Base: 2 mil a 10 mil contatos. Objetivo: trazer de volta quem parou de comprar'
    then raise exception 'fila errada: %', to_jsonb(r); end if;
    select * into strict r from public.lp_forms_leads_pendentes where lead_id = 'CC-AUTOTESTE2';
    if r.funil <> 'chatclean_lp_quiz' or r.principal_dor <> 'api_oficial' then raise exception 'LP principal mudou: %', to_jsonb(r); end if;
    j := public.ia_lead_formulario('5511900000001');
    if j->>'base' <> '2000_10000' or j->>'objetivo' <> 'reativar' or not (j->>'completo')::boolean then raise exception 'ia errada: %', j; end if;
    if public.ia_lead_formulario('5511900000002') ? 'base' then raise exception 'ia: base na LP principal'; end if;
    raise exception 'descartar' using errcode = 'P0999';
  exception when sqlstate 'P0999' then null;
  end;
end
$t$;
