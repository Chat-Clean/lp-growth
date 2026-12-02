-- IA comercial da ChatClean (repo Chat-Clean/iachatclean): leitura do formulário
-- antes da primeira mensagem (playbook do agente comercial, dez/2026, seção 01).
--
-- A IA chama esta função com o WhatsApp do lead e recebe só o que precisa para
-- abrir a conversa: de onde ele veio, se completou o formulário e as respostas.
-- Nada de e-mail, rastreio de anúncio ou dado de controle da automação.
--
-- Acesso: só a service_role (chave secreta guardada no Easypanel da IA). A chave
-- anon, que está no site, NÃO executa esta função: com ela qualquer um poderia
-- consultar um telefone e ver as respostas do lead.
--
-- Janela: formulário com atividade nos últimos 30 dias. Mais antigo que isso, a
-- IA trata o lead como "sem informação".
-- Comparação do número ignora o 9º dígito (DDD 84, 87, 92 chegam sem o 9 no WhatsApp).

create or replace function public.ia_nucleo_whatsapp(p text)
returns text
language sql
immutable
as $$
  select case
    when length(d) = 13 and left(d, 2) = '55' and substr(d, 5, 1) = '9'
      then left(d, 4) || substr(d, 6)
    else d
  end
  from (select regexp_replace(coalesce(p, ''), '\D', '', 'g') as d) s;
$$;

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

  -- Os dois existem: vale o mais recente.
  if v_lp.lead_id is not null
     and (v_ig.leadgen_id is null or v_lp.updated_at >= v_ig.created_at) then
    return jsonb_strip_nulls(jsonb_build_object(
      'fonte',      'lp',
      'funil',      v_lp.funil,
      'completo',   v_lp.completed_at is not null,
      'nome',       v_lp.nome,
      'empresa',    v_lp.empresa,
      'atendentes', v_lp.atendentes,
      'volume',     v_lp.volume_atendimentos,
      'segmento',   v_lp.segmento,
      'dor',        v_lp.principal_dor,
      'quando',     v_lp.updated_at
    ));
  end if;

  if v_ig.leadgen_id is not null then
    -- O formulário nativo da Meta só entrega quem enviou: é sempre completo.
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
