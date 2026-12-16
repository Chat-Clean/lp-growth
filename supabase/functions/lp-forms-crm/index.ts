// LP Forms ChatClean: envia ao CRM ChatClean (API Push), com nota interna e etiqueta, os leads do formulário da LP
// (lp_forms_leads) e os do formulário nativo da Meta (ig_forms_leads, gravados pela função ig-forms-webhook).
// Chamada a cada minuto pelo pg_cron (ver migrations/20261008_lp_forms_cron.sql).
//
// Segredos da função (Supabase > Edge Functions > Secrets):
//   CHATCLEAN_PUSH_URL  URL autenticada da API Push do canal, com o ?token=...  (obrigatório)
//   MODO_TESTE          "false" liga o envio de template. Qualquer outro valor (ou ausente) = só nota interna.
//   TEMPLATE_PARCIAL    hsmId do template para quem parou no meio (hoje: comercialretomada3, 2090372418499426)
//   TEMPLATE_COMPLETO   hsmId do template para quem preencheu tudo (vazio = comercialretomada2, 1720828559338994)
//   TEMPLATE_NO_EXPEDIENTE "true" volta a mandar o template também dentro do expediente (padrão: só fora dele).
//   ETIQUETA_LP         nome da etiqueta aplicada ao contato no CRM (padrão: "Lead LP Forms"). Precisa existir na plataforma.
//   ETIQUETA_LP_ID      id dessa etiqueta na plataforma (padrão: 1062). Usado só para conferir se ela ficou no contato.
//   TEMPLATE_IG         hsmId do template para os leads do formulário da Meta (vazio = só nota interna)
//   ETIQUETA_IG         nome da etiqueta dos leads do formulário da Meta (vazio = a fila de etiqueta deles espera)
//   ETIQUETA_IG_ID      id dessa etiqueta na plataforma (opcional, só para conferência)
//   NYXELFY_WEBHOOK_URL webhook que recebe o body de cada lead (LP e Meta). Sem ele o envio falha e tenta de novo depois.
//   PLANILHA_WEBHOOK_URL webhook do n8n que grava cada lead na planilha do Google (Leads dos Formulários). Idem.
//   REDIRECT_WEBHOOK_URL webhook da Growth que recebe o lead do link de redirecionamento qualificado pela IA
//                       (a automação deles distribui entre os vendedores). Sem ele a fila espera.
//   TEMPLATE_REDIRECT   hsmId do template de recepção para quem confirmou o número na página /confirmar e não
//                       chamou no WhatsApp em 10 minutos (vazio = ninguém recebe, a fila espera até 2 dias).
//   TEMPLATE_REDIRECT_PARAMS variáveis desse template separadas por "|" (vazio = template sem variáveis).
//   (As URLs ficam só nos segredos: este repositório é público e o endereço delas funciona como senha.)
//
// Tag de origem em todo body (pedido da Growth, 16/12): form_site (LP), form_nativo (Meta), redirecionamento.
// SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY já existem em toda Edge Function.

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const PUSH_URL = Deno.env.get("CHATCLEAN_PUSH_URL") ?? "";
const MODO_TESTE = (Deno.env.get("MODO_TESTE") ?? "true").toLowerCase() !== "false";
const TEMPLATE_PARCIAL = Deno.env.get("TEMPLATE_PARCIAL") ?? "";
// comercialretomada2 (Utilidade, canal ChatClean Oficial). O segredo TEMPLATE_COMPLETO, se preenchido, troca o template.
const TEMPLATE_COMPLETO = (Deno.env.get("TEMPLATE_COMPLETO") ?? "").trim() || "1720828559338994";
const ETIQUETA_LP = (Deno.env.get("ETIQUETA_LP") ?? "").trim() || "Lead LP Forms";
const ETIQUETA_LP_ID = (Deno.env.get("ETIQUETA_LP_ID") ?? "").trim() || "1062";
const TEMPLATE_IG = (Deno.env.get("TEMPLATE_IG") ?? "").trim();
const ETIQUETA_IG = (Deno.env.get("ETIQUETA_IG") ?? "").trim();
const ETIQUETA_IG_ID = (Deno.env.get("ETIQUETA_IG_ID") ?? "").trim();
const NYXELFY_URL = (Deno.env.get("NYXELFY_WEBHOOK_URL") ?? "").trim();
const PLANILHA_URL = (Deno.env.get("PLANILHA_WEBHOOK_URL") ?? "").trim();
const TEMPLATE_NO_EXPEDIENTE = (Deno.env.get("TEMPLATE_NO_EXPEDIENTE") ?? "").toLowerCase() === "true";
const REDIRECT_URL = (Deno.env.get("REDIRECT_WEBHOOK_URL") ?? "").trim();
const TEMPLATE_REDIRECT = (Deno.env.get("TEMPLATE_REDIRECT") ?? "").trim();
const TEMPLATE_REDIRECT_PARAMS = (Deno.env.get("TEMPLATE_REDIRECT_PARAMS") ?? "").split("|").map((s) => s.trim()).filter(Boolean);

const FUNIL_REDIRECT = "chatclean_lp_redirect";
// deno-lint-ignore no-explicit-any
const tagDo = (d: Record<string, any>) => d.funil === FUNIL_REDIRECT ? "redirecionamento" : "form_site";

type Etiqueta = { nome: string; id: string };
const ETQ_LP: Etiqueta = { nome: ETIQUETA_LP, id: ETIQUETA_LP_ID };
const ETQ_IG: Etiqueta = { nome: ETIQUETA_IG, id: ETIQUETA_IG_ID };

// {{2}} do comercialretomada3: "Olá, {{1}}. Notamos que seu atendimento com {{2}} ficou parado. Deseja continuar de onde parou?"
const CONTEXTO_PARCIAL = "a ChatClean pelo formulário do site";

// comercialretomada2: "Olá {{1}}, Sua solicitação sobre {{2}}, feita em {{3}}, ainda está aguardando retorno.
// Nosso time está disponível para continuar o atendimento quando você quiser." (botão de resposta rápida "Continuar")
const CONTEXTO_COMPLETO = "a ChatClean pelo formulário do site";

// Data do envio do formulário (dd/mm), no horário de Fortaleza, para o {{3}} do comercialretomada2.
function dataDoFormulario(d: Lead): string {
  const quando = new Date(d.completed_at ?? d.created_at ?? Date.now());
  return quando.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone: "America/Fortaleza" });
}

// Expediente do Comercial: seg a sex, 8h46 às 18h00, horário de Fortaleza (mesma janela do plantão da IA, spec 0008).
// Dentro dele o comercial abre a conversa com o template dele, então aqui vai só a nota interna.
// Fora dele o template segue: a resposta do lead abre a janela de 24h e a IA atende.
// Feriado ainda conta como expediente (o plantão da IA também não trata feriado nesta etapa).
function dentroDoExpediente(agora = new Date()): boolean {
  if (TEMPLATE_NO_EXPEDIENTE) return false;
  const p = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Fortaleza", weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false,
  }).formatToParts(agora);
  const get = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  if (["Sat", "Sun"].includes(get("weekday"))) return false;
  const minutos = (Number(get("hour")) % 24) * 60 + Number(get("minute"));
  return minutos >= 8 * 60 + 46 && minutos < 18 * 60;
}

// Janela para mandar template a quem não chamou (mesma regra da IA: nada entre 21h e 8h, horário de Fortaleza).
function horaDeMandarTemplate(agora = new Date()): boolean {
  const h = Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Fortaleza", hour: "2-digit", hour12: false }).format(agora)) % 24;
  return h >= 8 && h < 21;
}

// Cargo (LP principal desde 02/12). "Não tenho empresa" vira stage disqualified e não chega aqui.
const CARGO: Record<string, string> = {
  dono_socio: "Dono(a) ou sócio(a)", gestor: "Gerente ou coordenador(a)", atendente_vendedor: "Atendente ou vendedor(a)",
  autonomo: "Autônomo(a), trabalha sozinho(a)", sem_empresa: "Não tem empresa",
};
const ATENDENTES: Record<string, string> = { "1": "Só eu", "2-5": "2 a 5", "6-10": "6 a 10", "11+": "Mais de 10", "11-20": "11 a 20", "21+": "Mais de 20" };
const VOLUME: Record<string, string> = { ate_50: "Até 50", "50_100": "De 50 a 100", mais_100: "Mais de 100", nao_sei: "Não consigo contar" };
const SEGMENTO: Record<string, string> = {
  advocacia: "Escritório de advocacia", industria: "Indústria", varejo: "Varejo / loja",
  mercado: "Mercado / supermercado", saude: "Clínica / saúde", servicos: "Serviços", outro: "Outro",
};
const DOR: Record<string, string> = {
  nao_sei_conversao: "Não sei quantos leads viram vendas",
  demora_resposta: "Minha equipe demora para responder",
  sem_acompanhamento: "Não consigo acompanhar todos os atendimentos",
  falta_organizacao: "Perco clientes por falta de organização",
  quero_automatizar: "Quero automatizar parte do atendimento",
  fora_horario: "Perco quem chama fora do horário",
  base_parada: "Tenho uma base de contatos parada",
  // LP desde 16/12 (mesmas opções do formulário nativo da Meta, uma por produto)
  ver_atendimento: "Saber o que acontece no meu atendimento",
  demora_whatsapp: "Parar de perder cliente por demora no WhatsApp",
  ia_atendimento: "Colocar IA para atender meus clientes",
  disparo_base: "Fazer disparos em massa para a minha base de clientes",
  api_oficial: "Ter o WhatsApp oficial da empresa, sem risco de bloqueio",
};
// Coluna funil de lp_forms_leads (CC_CONFIG.funnel de cada LP).
const FUNIS: Record<string, string> = {
  chatclean_lp_quiz: "LP principal (diagnóstico)",
  chatclean_lp_black: "Black November",
  chatclean_lp_redirect: "Link de redirecionamento (confirme seu número)",
};
const ETAPAS: Record<string, string> = {
  whatsapp: "WhatsApp", nome: "Nome", cargo: "Cargo", empresa: "Empresa", atendentes: "Quantidade de atendentes",
  volume_atendimentos: "Volume de atendimentos", segmento: "Segmento", principal_dor: "Principal dor", email: "E-mail",
  contato: "Contato (nome, WhatsApp e e-mail)",
  numero: "Confirmou o número", ia_qualificou: "Qualificado pela IA", ia_desqualificou: "Desqualificado pela IA",
};
const MOTIVOS: Record<string, string> = {
  atendentes_1: "Atende sozinho (só eu)", sem_empresa: "Não tem empresa",
  triagem_incompleta: "Não respondeu a triagem toda",
};

// deno-lint-ignore no-explicit-any
type Lead = Record<string, any>;

const dbHeaders = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, "Content-Type": "application/json" };

function txt(v: unknown, mapa?: Record<string, string>): string {
  const s = (v ?? "").toString().trim();
  if (!s) return "(não respondeu)";
  return mapa?.[s] ?? s;
}

function montarEnvio(d: Lead) {
  const number = (d.whatsapp ?? "").toString().replace(/\D/g, "");
  const completo = d.tipo_envio === "complete";
  const jaAvisadoParcial = completo && !!d.crm_partial_sent_at;
  const etapa = (d.last_step ?? "").toString().replace("_digitando", "");
  const o = d.attribution ?? {};
  const origem = [o.utm_source, o.utm_medium, o.utm_campaign].filter(Boolean).join(" / ") || "direto";

  const nota = [
    completo ? "LEAD DO SITE - formulário COMPLETO" : "LEAD DO SITE - parou no meio do formulário",
    "",
    "WhatsApp: " + number,
    "Nome: " + txt(d.nome),
    "Cargo: " + txt(d.cargo, CARGO),
    "Empresa: " + txt(d.empresa),
    "Atendentes: " + txt(d.atendentes, ATENDENTES),
    "Atendimentos por dia: " + txt(d.volume_atendimentos, VOLUME),
    "Segmento: " + txt(d.segmento, SEGMENTO),
    "Principal dor: " + txt(d.principal_dor, DOR),
    "E-mail: " + txt(d.email),
    "",
    completo
      ? "Respondeu todas as etapas."
      : `Última etapa respondida: ${ETAPAS[etapa] ?? etapa} (de ${d.steps_total ?? 7} etapas)`,
    "LP: " + (FUNIS[d.funil] ?? txt(d.funil)),
    "Origem: " + origem,
    "Protocolo: " + d.lead_id,
  ].join("\n");

  const templateId = completo ? TEMPLATE_COMPLETO : TEMPLATE_PARCIAL;
  // Só nota interna: em teste, sem template configurado, quando o lead já recebeu o aviso de parcial e depois concluiu,
  // ou dentro do expediente (o comercial abre a conversa com o template dele; este seria o terceiro).
  const somenteNota = MODO_TESTE || !templateId || jaAvisadoParcial || dentroDoExpediente();
  const primeiroNome = (d.nome ?? "").toString().trim().split(/\s+/)[0] || "tudo bem";

  // deno-lint-ignore no-explicit-any
  const payload: Record<string, any> = {
    number,
    externalKey: `lpforms-${d.lead_id}-${completo ? "completo" : "parcial"}`,
    note: { body: nota },
  };
  if (somenteNota) {
    payload.body = completo ? "Lead do site - formulário completo" : "Lead do site - formulário incompleto";
    payload.onlyNote = true;
  } else {
    payload.templateId = templateId;
    payload.params = completo
      ? [primeiroNome, CONTEXTO_COMPLETO, dataDoFormulario(d)]
      : [primeiroNome, CONTEXTO_PARCIAL];
  }

  return {
    numeroValido: /^55\d{10,11}$/.test(number),
    campoEnviado: completo ? "crm_complete_sent_at" : "crm_partial_sent_at",
    modo: somenteNota ? "somente_nota" : "template",
    payload,
  };
}

async function atualizar(tabela: string, chave: string, id: string, campos: Record<string, unknown>) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${tabela}?${chave}=eq.${encodeURIComponent(id)}`, {
    method: "PATCH", headers: { ...dbHeaders, Prefer: "return=minimal" }, body: JSON.stringify(campos),
  });
  if (!r.ok) console.error("falha ao atualizar", tabela, id, r.status, await r.text());
}
const atualizarLead = (leadId: string, campos: Record<string, unknown>) => atualizar("lp_forms_leads", "lead_id", leadId, campos);
const atualizarIg = (leadgenId: string, campos: Record<string, unknown>) => atualizar("ig_forms_leads", "leadgen_id", leadgenId, campos);

// Etiqueta o contato no CRM pela API de Contatos (mesmo servidor e token da URL do Push).
// As rotas /v1/contacts exigem o token no header Bearer; ?token= só funciona na rota do Push.
// Etiquetas são acumulativas: enviar só a nossa não remove as que o contato já tem.
function idValido(id: unknown): number | null {
  return Number.isInteger(Number(id)) && Number(id) > 0 ? Number(id) : null;
}
// Na resposta do Push o "id" da raiz é o do atendimento: do contato só serve o contact.id.
// deno-lint-ignore no-explicit-any
const idNoPush = (j: any) => idValido(j?.contact?.id ?? j?.data?.contact?.id);
// deno-lint-ignore no-explicit-any
const idNaBusca = (j: any) => idValido(j?.id ?? j?.data?.id);
// deno-lint-ignore no-explicit-any
function temEtiqueta(tags: any[], etq: Etiqueta): boolean {
  const alvo = etq.nome.toLowerCase();
  const id = etq.id || "-";
  return tags.some((t) => {
    if (typeof t === "number") return String(t) === id;
    if (typeof t === "string") return t.toLowerCase() === alvo || t === id;
    return String(t?.id ?? t?.tagId ?? "") === id ||
      (t?.tag ?? t?.title ?? t?.name ?? "").toString().toLowerCase() === alvo;
  });
}

async function etiquetar(number: string, respostaPush: unknown, etq: Etiqueta) {
  const url = new URL(PUSH_URL);
  const token = url.searchParams.get("token") ?? "";
  if (!token) throw new Error("token ausente na CHATCLEAN_PUSH_URL");
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  const base = `${url.origin}/v1/contacts`;

  let contactId = idNoPush(respostaPush);
  // O WhatsApp registra muitos celulares sem o 9 (ex.: DDD 84), então a plataforma pode ter o contato com
  // 12 dígitos enquanto o formulário guarda 13. Busca pelo número como veio e, se não achar, pela outra forma.
  const formas = [number];
  if (/^55\d{2}9\d{8}$/.test(number)) formas.push(number.slice(0, 4) + number.slice(5));
  else if (/^55\d{2}\d{8}$/.test(number)) formas.push(number.slice(0, 4) + "9" + number.slice(4));
  let ultimaResposta = "";
  for (const forma of formas) {
    if (contactId) break;
    const r = await fetch(`${base}/number/${forma}`, { headers, signal: AbortSignal.timeout(10000) });
    ultimaResposta = await r.text();
    if (!r.ok && r.status !== 404) throw new Error(`busca do contato respondeu ${r.status}: ${ultimaResposta.slice(0, 200)}`);
    try { contactId = idNaBusca(JSON.parse(ultimaResposta)); } catch { /* corpo vazio ou não-JSON */ }
  }
  if (!contactId) throw new Error(`contato não encontrado pelo número (com e sem o 9): ${ultimaResposta.slice(0, 120) || "(resposta vazia)"}`);

  const r = await fetch(`${base}/${contactId}`, {
    method: "PATCH", headers, body: JSON.stringify({ tags: [etq.nome] }), signal: AbortSignal.timeout(10000),
  });
  const texto = await r.text();
  if (!r.ok) throw new Error(`etiqueta respondeu ${r.status}: ${texto.slice(0, 200)}`);
  // Se a resposta trouxer as etiquetas e a nossa não estiver lá, o PATCH não aplicou (nome diferente do cadastrado?).
  let tags: unknown = null;
  try { const j = JSON.parse(texto); tags = j?.tags ?? j?.data?.tags; } catch { /* resposta sem JSON */ }
  if (Array.isArray(tags) && !temEtiqueta(tags, etq)) throw new Error(`etiqueta "${etq.nome}" não ficou no contato ${contactId}`);
}

// Tenta etiquetar e devolve as colunas de controle da etiqueta para gravar no lead.
// contarTentativa = false no envio: a view de pendentes não traz crm_etiqueta_tentativas, então quem conta é só a fila de etiqueta.
async function tentarEtiqueta(d: Lead, respostaPush: unknown, contarTentativa = true, etq: Etiqueta = ETQ_LP): Promise<Record<string, unknown>> {
  const number = (d.whatsapp ?? "").toString().replace(/\D/g, "");
  try {
    await etiquetar(number, respostaPush, etq);
    return { crm_etiqueta_at: new Date().toISOString(), crm_etiqueta_erro: null };
  } catch (e) {
    const erro = (e instanceof Error ? e.message : String(e)).slice(0, 500);
    console.error("etiqueta", d.lead_id ?? d.leadgen_id, erro);
    return contarTentativa
      ? { crm_etiqueta_tentativas: (d.crm_etiqueta_tentativas ?? 0) + 1, crm_etiqueta_erro: erro }
      : { crm_etiqueta_erro: erro };
  }
}

async function processar(d: Lead) {
  const envio = montarEnvio(d);
  try {
    if (!envio.numeroValido) throw new Error("numero de WhatsApp fora do formato 55 + DDD + numero");
    const r = await fetch(PUSH_URL, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(envio.payload), signal: AbortSignal.timeout(15000),
    });
    const resposta = await r.text();
    if (!r.ok) throw new Error(`CRM respondeu ${r.status}: ${resposta.slice(0, 300)}`);

    // O lead já está no CRM. A etiqueta é feita na sequência; se falhar, volta pela fila de etiqueta
    // (lp_forms_leads_etiquetar) nas próximas execuções, sem reenviar a nota nem o template.
    // Quem já foi etiquetado como parcial recebe o PATCH de novo ao concluir: é inofensivo, a etiqueta não duplica.
    let json: unknown = null;
    try { json = JSON.parse(resposta); } catch { /* resposta sem JSON: a etiqueta busca o contato pelo número */ }
    const etiqueta = await tentarEtiqueta(d, json, false);
    await atualizarLead(d.lead_id, { [envio.campoEnviado]: new Date().toISOString(), crm_last_error: null, ...etiqueta });
    return { lead_id: d.lead_id, tipo: d.tipo_envio, modo: envio.modo, ok: true, etiqueta: etiqueta.crm_etiqueta_erro ?? "ok" };
  } catch (e) {
    const erro = (e instanceof Error ? e.message : String(e)).slice(0, 500);
    await atualizarLead(d.lead_id, { crm_attempts: (d.crm_attempts ?? 0) + 1, crm_last_error: erro });
    return { lead_id: d.lead_id, tipo: d.tipo_envio, modo: envio.modo, ok: false, erro };
  }
}

// Leads que já estão no CRM e ainda não têm a etiqueta (os enviados antes dela existir e as falhas anteriores).
async function processarEtiqueta(d: Lead) {
  const campos = await tentarEtiqueta(d, null);
  await atualizarLead(d.lead_id, campos);
  return { lead_id: d.lead_id, etiqueta: campos.crm_etiqueta_erro ?? "ok" };
}

/* ---------------- Formulário nativo da Meta (ig_forms_leads) ----------------
   Só chega lead completo (a Meta não entrega quem abandonou), então é um envio por lead, como o "completo" da LP. */

// Campos padrão de contato da Meta, mostrados separados no topo da nota.
const CAMPOS_CONTATO = new Set(["full_name", "first_name", "last_name", "phone_number", "email"]);

// Os nomes de campo da Meta vêm como slug ("quantas_pessoas_atendem?"): deixa legível na nota.
function pergunta(k: string): string {
  const t = k.replace(/_/g, " ").replace(/\s+/g, " ").trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

function montarEnvioIg(d: Lead) {
  const number = (d.whatsapp ?? "").toString().replace(/\D/g, "");
  const respostas: Record<string, string> = d.respostas ?? {};
  const origem = [d.campanha_nome, d.adset_nome, d.ad_nome].filter(Boolean).join(" / ") || "(sem anúncio: orgânico ou teste)";
  const plataforma = ({ ig: "Instagram", fb: "Facebook" } as Record<string, string>)[d.plataforma ?? ""] ?? (d.plataforma || "Instagram/Facebook");

  const nota = [
    "LEAD DO FORMULÁRIO DA META - " + plataforma,
    "",
    "WhatsApp: " + number,
    "Nome: " + txt(d.nome),
    "E-mail: " + txt(d.email),
    "",
    "Respostas:",
    ...Object.entries(respostas)
      .filter(([k]) => !CAMPOS_CONTATO.has(k.toLowerCase())) // já estão no topo da nota
      .map(([k, v]) => `- ${pergunta(k)}: ${txt(v)}`),
    "",
    "Formulário: " + txt(d.form_nome ?? d.form_id),
    "Origem: " + origem,
    "ID do lead na Meta: " + d.leadgen_id,
  ].join("\n").slice(0, 4000);

  const somenteNota = MODO_TESTE || !TEMPLATE_IG;
  const primeiroNome = (d.nome ?? "").toString().trim().split(/\s+/)[0] || "tudo bem";
  // deno-lint-ignore no-explicit-any
  const payload: Record<string, any> = { number, externalKey: `igforms-${d.leadgen_id}`, note: { body: nota } };
  if (somenteNota) {
    payload.body = "Lead do formulário da Meta";
    payload.onlyNote = true;
  } else {
    payload.templateId = TEMPLATE_IG;
    payload.params = [primeiroNome];
  }
  return { numeroValido: /^55\d{10,11}$/.test(number), modo: somenteNota ? "somente_nota" : "template", payload };
}

async function processarIg(d: Lead) {
  const envio = montarEnvioIg(d);
  try {
    if (!envio.numeroValido) throw new Error("lead sem WhatsApp no formato 55 + DDD + número (o formulário pede telefone?)");
    const r = await fetch(PUSH_URL, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(envio.payload), signal: AbortSignal.timeout(15000),
    });
    const resposta = await r.text();
    if (!r.ok) throw new Error(`CRM respondeu ${r.status}: ${resposta.slice(0, 300)}`);

    let json: unknown = null;
    try { json = JSON.parse(resposta); } catch { /* sem JSON: a etiqueta busca o contato pelo número */ }
    // Sem ETIQUETA_IG configurada a etiqueta fica para a fila (ig_forms_leads_etiquetar), sem gastar tentativa.
    const etiqueta = ETIQUETA_IG ? await tentarEtiqueta(d, json, true, ETQ_IG) : {};
    await atualizarIg(d.leadgen_id, { crm_sent_at: new Date().toISOString(), crm_last_error: null, ...etiqueta });
    return { leadgen_id: d.leadgen_id, modo: envio.modo, ok: true, etiqueta: ETIQUETA_IG ? (etiqueta.crm_etiqueta_erro ?? "ok") : "aguardando ETIQUETA_IG" };
  } catch (e) {
    const erro = (e instanceof Error ? e.message : String(e)).slice(0, 500);
    await atualizarIg(d.leadgen_id, { crm_attempts: (d.crm_attempts ?? 0) + 1, crm_last_error: erro });
    return { leadgen_id: d.leadgen_id, modo: envio.modo, ok: false, erro };
  }
}

async function processarEtiquetaIg(d: Lead) {
  const campos = await tentarEtiqueta(d, null, true, ETQ_IG);
  await atualizarIg(d.leadgen_id, campos);
  return { leadgen_id: d.leadgen_id, etiqueta: campos.crm_etiqueta_erro ?? "ok" };
}

async function lerFila(view: string): Promise<Lead[]> {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${view}?select=*&limit=20`, { headers: dbHeaders });
  if (!r.ok) { console.error("falha ao ler", view, r.status, await r.text()); return []; }
  return await r.json();
}

/* ---------------- Webhook da Nyxelfy e planilha do Google (todo lead de formulário, LP e Meta) ----------------
   Independe do CRM: roda mesmo sem CHATCLEAN_PUSH_URL. A LP reenvia quando o estágio ou a etapa muda
   (nyxelfy_estado difere de "stage|etapa"); a Meta envia uma vez (nyxelfy_enviado_em nulo).
   Controle nas views lp_forms_leads_nyxelfy_pendentes e ig_forms_leads_nyxelfy_pendentes (até 5 tentativas).
   Cada lead vai primeiro à planilha (n8n, que grava por upsert: repetir não duplica linha) e depois à Nyxelfy. */

const STATUS_LP: Record<string, string> = {
  partial: "parou no meio do formulário", complete: "preencheu o formulário completo", disqualified: "desqualificado",
};
const STATUS_REDIRECT: Record<string, string> = {
  partial: "confirmou o número (triagem no WhatsApp pendente)", complete: "qualificado pela IA no WhatsApp",
  disqualified: "desqualificado pela IA no WhatsApp",
};
function statusDo(d: Lead): string {
  return ((d.funil === FUNIL_REDIRECT ? STATUS_REDIRECT : STATUS_LP)[d.stage]) ?? d.stage;
}
const semNulos = (o: Lead): Lead => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined));

function estadoNyx(d: Lead): string {
  return `${d.stage}|${(d.last_step ?? "").toString().replace(/_digitando$/, "")}`;
}

function corpoNyxLp(d: Lead) {
  const A = d.attribution ?? {};
  const F = d.first_touch ?? {};
  // deno-lint-ignore no-unused-vars
  const { attribution, first_touch, nyxelfy_estado, nyxelfy_enviado_em, nyxelfy_tentativas, nyxelfy_erro, ...todos } = d;
  // Controle interno das filas do redirecionamento não vai no body.
  const resto = Object.fromEntries(Object.entries(todos).filter(([k]) => !k.startsWith("redirect_")));
  const lead = {
    ...resto,
    utm_source: A.utm_source ?? null, utm_medium: A.utm_medium ?? null, utm_campaign: A.utm_campaign ?? null,
    utm_content: A.utm_content ?? null, utm_term: A.utm_term ?? null, utm_id: A.utm_id ?? null, fbclid: A.fbclid ?? null,
    landing_page: A.landing_page ?? null, referrer: A.referrer ?? null, attr_lp: A.lp ?? null, attr_empresa: A.empresa ?? null,
    ft_ts: F.ts ?? null, ft_utm_source: F.utm_source ?? null, ft_utm_medium: F.utm_medium ?? null, ft_utm_campaign: F.utm_campaign ?? null,
    ft_utm_content: F.utm_content ?? null, ft_utm_term: F.utm_term ?? null, ft_utm_id: F.utm_id ?? null,
    ft_landing_page: F.landing_page ?? null, ft_referrer: F.referrer ?? null,
  };
  const etapa = (d.last_step ?? "").toString().replace(/_digitando$/, "");
  const tag = tagDo(d);
  return {
    origem: "lp_forms", tag, tabela: "lp_forms_leads", historico: false,
    evento: d.stage, status: statusDo(d),
    ultima_etapa_legivel: ETAPAS[etapa] ?? (etapa || null),
    lead: {
      tag, status: statusDo(d), ultima_etapa_legivel: ETAPAS[etapa] ?? (etapa || null), ...lead,
      motivo_desqualificacao: d.motivo_desqualificacao ? (MOTIVOS[d.motivo_desqualificacao] ?? d.motivo_desqualificacao) : null,
    },
    attribution: semNulos({
      utm_source: A.utm_source, utm_medium: A.utm_medium, utm_campaign: A.utm_campaign, utm_content: A.utm_content,
      utm_term: A.utm_term, utm_id: A.utm_id, fbclid: A.fbclid, landing_page: A.landing_page, referrer: A.referrer,
    }),
    first_touch: semNulos(F),
  };
}

function corpoNyxIg(d: Lead) {
  // deno-lint-ignore no-unused-vars
  const { nyxelfy_enviado_em, nyxelfy_tentativas, nyxelfy_erro, ...lead } = d;
  return {
    origem: "meta_forms", tag: "form_nativo", tabela: "ig_forms_leads", historico: false,
    evento: "complete", status: "formulário da Meta (sempre completo)", lead: { tag: "form_nativo", ...lead },
  };
}

// Progresso anônimo da LP (lp_forms_progresso): só vai à planilha, na mesma aba e com o mesmo lead_id do lead,
// então quem termina o formulário tem a linha completada depois pelo lp_forms_leads.
function corpoProgresso(d: Lead) {
  const A = d.attribution ?? {};
  // deno-lint-ignore no-unused-vars
  const { attribution, planilha_estado, planilha_enviado_em, planilha_tentativas, planilha_erro, ...resto } = d;
  const status = d.stage === "disqualified" ? "desqualificado na LP" : "parou no meio do formulário (sem WhatsApp)";
  const etapa = ETAPAS[d.last_step] ?? d.last_step;
  return {
    origem: "lp_forms", tag: "form_site", tabela: "lp_forms_progresso", historico: false,
    evento: d.stage, status, ultima_etapa_legivel: etapa,
    lead: {
      tag: "form_site", status, ultima_etapa_legivel: etapa, ...resto,
      motivo_desqualificacao: d.motivo ? (MOTIVOS[d.motivo] ?? d.motivo) : null,
      utm_source: A.utm_source ?? null, utm_medium: A.utm_medium ?? null, utm_campaign: A.utm_campaign ?? null,
      utm_content: A.utm_content ?? null, utm_term: A.utm_term ?? null, landing_page: A.landing_page ?? null,
    },
  };
}

async function postarJson(url: string, nome: string, corpo: unknown) {
  if (!url) throw new Error(`${nome}: segredo da URL não configurado`);
  const r = await fetch(url, {
    method: "POST", headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify(corpo), signal: AbortSignal.timeout(20000),
  });
  if (!r.ok) throw new Error(`${nome} respondeu ${r.status}: ${(await r.text()).slice(0, 200)}`);
}
const postarNyx = (corpo: unknown) => postarJson(NYXELFY_URL, "webhook", corpo);
const postarPlanilha = (corpo: unknown) => postarJson(PLANILHA_URL, "planilha", corpo);

async function processarNyxLp(d: Lead) {
  const estado = estadoNyx(d);
  try {
    const corpo = corpoNyxLp(d);
    await postarPlanilha(corpo);
    await postarNyx(corpo);
    await atualizarLead(d.lead_id, { nyxelfy_estado: estado, nyxelfy_enviado_em: new Date().toISOString(), nyxelfy_tentativas: 0, nyxelfy_erro: null });
    return { lead_id: d.lead_id, estado, ok: true };
  } catch (e) {
    const erro = (e instanceof Error ? e.message : String(e)).slice(0, 500);
    await atualizarLead(d.lead_id, { nyxelfy_tentativas: (d.nyxelfy_tentativas ?? 0) + 1, nyxelfy_erro: erro });
    return { lead_id: d.lead_id, estado, ok: false, erro };
  }
}

async function processarNyxIg(d: Lead) {
  try {
    const corpo = corpoNyxIg(d);
    await postarPlanilha(corpo);
    await postarNyx(corpo);
    await atualizarIg(d.leadgen_id, { nyxelfy_enviado_em: new Date().toISOString(), nyxelfy_tentativas: 0, nyxelfy_erro: null });
    return { leadgen_id: d.leadgen_id, ok: true };
  } catch (e) {
    const erro = (e instanceof Error ? e.message : String(e)).slice(0, 500);
    await atualizarIg(d.leadgen_id, { nyxelfy_tentativas: (d.nyxelfy_tentativas ?? 0) + 1, nyxelfy_erro: erro });
    return { leadgen_id: d.leadgen_id, ok: false, erro };
  }
}

const atualizarProgresso = (leadId: string, campos: Record<string, unknown>) => atualizar("lp_forms_progresso", "lead_id", leadId, campos);

async function processarProgresso(d: Lead) {
  const estado = `${d.stage}|${d.last_step ?? ""}`;
  try {
    await postarPlanilha(corpoProgresso(d));
    await atualizarProgresso(d.lead_id, { planilha_estado: estado, planilha_enviado_em: new Date().toISOString(), planilha_tentativas: 0, planilha_erro: null });
    return { lead_id: d.lead_id, estado, ok: true };
  } catch (e) {
    const erro = (e instanceof Error ? e.message : String(e)).slice(0, 500);
    await atualizarProgresso(d.lead_id, { planilha_tentativas: (d.planilha_tentativas ?? 0) + 1, planilha_erro: erro });
    return { lead_id: d.lead_id, estado, ok: false, erro };
  }
}

// Cada lead sai um de cada vez, na ordem de chegada: o webhook recebe os eventos do mesmo lead na sequência certa.
async function enviarNyxelfy() {
  const lp: unknown[] = [];
  const ig: unknown[] = [];
  const progresso: unknown[] = [];
  try {
    for (const d of await lerFila("lp_forms_leads_nyxelfy_pendentes")) lp.push(await processarNyxLp(d));
    for (const d of await lerFila("ig_forms_leads_nyxelfy_pendentes")) ig.push(await processarNyxIg(d));
    for (const d of await lerFila("lp_forms_progresso_planilha_pendentes")) progresso.push(await processarProgresso(d));
  } catch (e) {
    console.error("nyxelfy", e instanceof Error ? e.message : String(e));
  }
  return { lp, ig, progresso };
}

/* ---------------- Link de redirecionamento (funil chatclean_lp_redirect) ----------------
   A página /confirmar grava só o número. Quem faz a triagem é a IA da ChatClean, no WhatsApp oficial; ela registra
   a chegada e o resultado pela função ia_redirect_registrar. Aqui ficam só duas filas:
   1. lp_forms_redirect_webhook_pendentes: qualificado pela IA -> webhook da Growth (REDIRECT_WEBHOOK_URL), que
      distribui entre os vendedores e manda o template pelo número de cada um.
   2. lp_forms_redirect_template_pendentes: confirmou o número e não chamou em 10 min -> template de recepção
      (TEMPLATE_REDIRECT) pelo canal oficial; a resposta cai na IA. Só entre 8h e 21h. */

async function processarRedirectWebhook(d: Lead) {
  try {
    if (!REDIRECT_URL) throw new Error("segredo REDIRECT_WEBHOOK_URL não configurado");
    const corpo = { ...corpoNyxLp(d), evento: "qualificado" };
    await postarJson(REDIRECT_URL, "webhook do redirecionamento", corpo);
    await atualizarLead(d.lead_id, { redirect_webhook_enviado_em: new Date().toISOString(), redirect_webhook_erro: null });
    return { lead_id: d.lead_id, ok: true };
  } catch (e) {
    const erro = (e instanceof Error ? e.message : String(e)).slice(0, 500);
    await atualizarLead(d.lead_id, { redirect_webhook_tentativas: (d.redirect_webhook_tentativas ?? 0) + 1, redirect_webhook_erro: erro });
    return { lead_id: d.lead_id, ok: false, erro };
  }
}

async function processarRedirectTemplate(d: Lead) {
  const number = (d.whatsapp ?? "").toString().replace(/\D/g, "");
  try {
    if (!/^55\d{10,11}$/.test(number)) throw new Error("numero de WhatsApp fora do formato 55 + DDD + numero");
    const nota = [
      "LEAD DO LINK DE REDIRECIONAMENTO - confirmou o número e não chamou no WhatsApp em 10 minutos",
      "",
      "WhatsApp: " + number,
      "Template de recepção enviado. Quando ele responder, a IA faz a triagem.",
      "Protocolo: " + d.lead_id,
    ].join("\n");
    const r = await fetch(PUSH_URL, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        number, externalKey: `lpredirect-${d.lead_id}-recepcao`, note: { body: nota },
        templateId: TEMPLATE_REDIRECT, params: TEMPLATE_REDIRECT_PARAMS,
      }),
      signal: AbortSignal.timeout(15000),
    });
    const resposta = await r.text();
    if (!r.ok) throw new Error(`CRM respondeu ${r.status}: ${resposta.slice(0, 300)}`);
    await atualizarLead(d.lead_id, { redirect_template_enviado_em: new Date().toISOString(), redirect_template_erro: null });
    return { lead_id: d.lead_id, ok: true };
  } catch (e) {
    const erro = (e instanceof Error ? e.message : String(e)).slice(0, 500);
    await atualizarLead(d.lead_id, { redirect_template_tentativas: (d.redirect_template_tentativas ?? 0) + 1, redirect_template_erro: erro });
    return { lead_id: d.lead_id, ok: false, erro };
  }
}

async function enviarRedirect() {
  const webhook: unknown[] = [];
  let template: unknown = [];
  try {
    for (const d of await lerFila("lp_forms_redirect_webhook_pendentes")) webhook.push(await processarRedirectWebhook(d));
    if (!PUSH_URL || MODO_TESTE || !TEMPLATE_REDIRECT) template = "aguardando TEMPLATE_REDIRECT (ou modo teste)";
    else if (!horaDeMandarTemplate()) template = "fora da janela 8h-21h";
    else template = await Promise.all((await lerFila("lp_forms_redirect_template_pendentes")).map(processarRedirectTemplate));
  } catch (e) {
    console.error("redirect", e instanceof Error ? e.message : String(e));
  }
  return { webhook, template };
}

// O segredo do agendamento é gerado e guardado no Vault do banco; a conferência é feita lá (lp_forms_cron_autorizado).
async function autorizado(req: Request): Promise<boolean> {
  const segredo = req.headers.get("x-cron-secret") ?? "";
  if (segredo.length < 32) return false;
  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/lp_forms_cron_autorizado`, {
    method: "POST", headers: dbHeaders, body: JSON.stringify({ p_segredo: segredo }),
  });
  return r.ok && (await r.json()) === true;
}

Deno.serve(async (req) => {
  if (!(await autorizado(req))) return new Response("nao autorizado", { status: 401 });
  // Planilha e webhook da Nyxelfy primeiro: não dependem do CRM, e uma falha deles não trava os envios abaixo.
  const nyxelfy = await enviarNyxelfy();
  const redirect = await enviarRedirect();
  // Sem a URL do Push nada é enviado e os leads continuam na fila, esperando a configuração.
  if (!PUSH_URL) return Response.json({ aguardando: "segredo CHATCLEAN_PUSH_URL ainda nao configurado", processados: 0, nyxelfy, redirect });

  // Primeiro a fila de etiqueta, depois os envios: assim um lead enviado agora não é etiquetado duas vezes na mesma execução.
  const re = await fetch(`${SUPABASE_URL}/rest/v1/lp_forms_leads_etiquetar?select=*&limit=20`, { headers: dbHeaders });
  if (!re.ok) console.error("falha ao ler a fila de etiqueta", re.status, await re.text());
  const etiquetas = re.ok ? await Promise.all(((await re.json()) as Lead[]).map(processarEtiqueta)) : [];

  const r = await fetch(`${SUPABASE_URL}/rest/v1/lp_forms_leads_pendentes?select=*&limit=20`, { headers: dbHeaders });
  if (!r.ok) return Response.json({ erro: "falha ao ler a fila", detalhe: await r.text() }, { status: 500 });
  const pendentes: Lead[] = await r.json();

  const resultados = await Promise.all(pendentes.map(processar));

  // Formulário nativo da Meta: mesma ordem (etiqueta antes do envio). Falha aqui não afeta os leads da LP.
  const etiquetasIg = ETIQUETA_IG ? await Promise.all((await lerFila("ig_forms_leads_etiquetar")).map(processarEtiquetaIg)) : [];
  const resultadosIg = await Promise.all((await lerFila("ig_forms_leads_pendentes")).map(processarIg));

  return Response.json({ modo_teste: MODO_TESTE, processados: resultados.length, resultados, etiquetas, meta: { resultados: resultadosIg, etiquetas: etiquetasIg }, nyxelfy, redirect });
});
