// Cliente da plataforma nova da ChatClean (chat.chatclean.com.br). Documentação: docs.chatclean.com.br.
// Não lê o ambiente nem o banco: recebe tudo por parâmetro, para poder ser testado sem rede.

// deno-lint-ignore no-explicit-any
export type Json = Record<string, any>;
export type Config = { url: string; conta: number; canal: number; token: string; fetchFn?: typeof fetch };
export type Template = { nome: string; params: string[]; texto: string };

const FERIADOS_FIXOS = ["01-01", "04-21", "05-01", "09-07", "10-12", "11-02", "11-15", "11-20", "12-25"];

// Mesma regra da IA (horario.js): feriado nacional fixo, mais os do segredo FERIADOS ("2027-02-09=Carnaval,06-24").
export function ehFeriado(iso: string, extras = ""): boolean {
  const lista = extras.split(",").map((s) => s.split("=")[0].trim()).filter(Boolean);
  return FERIADOS_FIXOS.includes(iso.slice(5)) || lista.includes(iso) || lista.includes(iso.slice(5));
}

// Dia e minuto em Natal-RN (UTC-3 fixo).
export function horaLocal(agora: Date) {
  const l = new Date(agora.getTime() - 3 * 3600 * 1000);
  return { iso: l.toISOString().slice(0, 10), diaDaSemana: l.getUTCDay(), minutos: l.getUTCHours() * 60 + l.getUTCMinutes() };
}

// Comercial: seg a sex, 8h46 às 18h00 (o minuto do fechamento ainda é dele, como no plantão da IA), fora feriado.
export function comercialAtende(agora: Date, feriados = ""): boolean {
  const l = horaLocal(agora);
  return l.diaDaSemana >= 1 && l.diaDaSemana <= 5 && !ehFeriado(l.iso, feriados) && l.minutos >= 526 && l.minutos <= 1080;
}

// Celular com e sem o 9 é a mesma pessoa.
export function nucleo(numero: string): string {
  const d = (numero ?? "").replace(/\D/g, "");
  return /^55\d{2}9\d{8}$/.test(d) ? d.slice(0, 4) + d.slice(5) : d;
}

export const temHumano = (c: Json) => Boolean(c?.meta?.assignee) && c.meta.assignee_type !== "AgentBot";

export function criarCrmV2(cfg: Config) {
  const raiz = `${cfg.url.replace(/\/+$/, "")}/api/v1/accounts/${cfg.conta}`;
  const fetchFn = cfg.fetchFn ?? fetch;

  async function chamar(metodo: string, caminho: string, corpo?: unknown): Promise<Json> {
    const r = await fetchFn(`${raiz}/${caminho}`, {
      method: metodo,
      headers: { Authorization: `Bearer ${cfg.token}`, "Content-Type": "application/json", Accept: "application/json" },
      body: corpo === undefined ? undefined : JSON.stringify(corpo),
      signal: AbortSignal.timeout(15000),
    });
    const texto = await r.text();
    if (!r.ok) throw new Error(`CRM ${metodo} ${caminho.split("?")[0]} respondeu ${r.status}: ${texto.slice(0, 200)}`);
    try { return texto ? JSON.parse(texto) : {}; } catch { return {}; }
  }

  async function contato(numero: string, nome?: string): Promise<Json> {
    const alvo = nucleo(numero);
    const busca = await chamar("GET", `contacts/search?q=${alvo.slice(-8)}`);
    const achado = (busca.payload ?? []).find((c: Json) => nucleo(c.phone_number ?? "") === alvo);
    if (achado) return achado;
    const novo = await chamar("POST", "contacts", { inbox_id: cfg.canal, name: nome || `+${numero}`, phone_number: `+${numero}` });
    const c = novo.payload?.contact ?? novo.payload ?? novo;
    if (!c?.id) throw new Error("CRM não devolveu o contato criado");
    return c;
  }

  const conversa = (id: number) => chamar("GET", `conversations/${id}`);

  // A conversa em andamento do contato no canal oficial ou, sem nenhuma, uma nova.
  async function conversaDo(c: Json): Promise<Json> {
    const lista = await chamar("GET", `contacts/${c.id}/conversations`);
    const ativa = (lista.payload ?? [])
      .filter((x: Json) => x.inbox_id === cfg.canal && x.status !== "resolved")
      .sort((a: Json, b: Json) => b.id - a.id)[0];
    if (ativa) return ativa;
    const origem = (c.contact_inboxes ?? []).find((i: Json) => i.inbox?.id === cfg.canal)?.source_id;
    const nova = await chamar("POST", "conversations", { inbox_id: cfg.canal, contact_id: c.id, status: "pending", ...(origem ? { source_id: origem } : {}) });
    if (!nova.id) throw new Error("CRM não devolveu a conversa criada");
    return nova;
  }

  const nota = (id: number, texto: string) =>
    chamar("POST", `conversations/${id}/messages`, { content: texto, message_type: "outgoing", private: true });

  const template = (id: number, t: Template) =>
    chamar("POST", `conversations/${id}/messages`, {
      content: t.texto, message_type: "outgoing",
      template_params: {
        name: t.nome, category: "UTILITY", language: "pt_BR",
        processed_params: { body: Object.fromEntries(t.params.map((p, i) => [String(i + 1), p])) },
      },
    });

  // Primeiro o dono, depois abrir: aberta sem dono, o canal distribuiria sozinho para qualquer usuário.
  async function entregar(id: number, vendedor: number) {
    await chamar("POST", `conversations/${id}/assignments`, { assignee_id: vendedor });
    await chamar("POST", `conversations/${id}/toggle_status`, { status: "open" });
  }

  // A rota troca a lista inteira de etiquetas: soma a nossa às que já existem.
  async function etiquetar(tipo: "contacts" | "conversations", id: number, etiqueta: string) {
    const atuais: string[] = (await chamar("GET", `${tipo}/${id}/labels`)).payload ?? [];
    if (atuais.includes(etiqueta)) return;
    const r = await chamar("POST", `${tipo}/${id}/labels`, { labels: [...atuais, etiqueta] });
    if (Array.isArray(r.payload) && !r.payload.includes(etiqueta)) throw new Error(`etiqueta "${etiqueta}" não ficou em ${tipo}/${id}`);
  }

  async function contatoFalou(id: number): Promise<boolean> {
    const m = await chamar("GET", `conversations/${id}/messages`);
    return (m.payload ?? []).some((x: Json) => x.message_type === 0);
  }

  return { contato, conversa, conversaDo, nota, template, entregar, etiquetar, contatoFalou };
}
export type CrmV2 = ReturnType<typeof criarCrmV2>;

export type Envio = {
  numero: string; nome?: string; nota: string; chave: string; etiqueta?: string;
  template: Template | null; passos: Json; expediente: boolean;
};

// Um lead: nota sempre; no expediente, entrega ao vendedor da vez; fora dele, o template (se a janela estiver fechada)
// e a conversa fica com a IA. `gravar` salva cada passo na hora: se algo falhar no meio, a próxima tentativa continua dali.
export async function enviarLead(
  crm: CrmV2, e: Envio, vendedorDaVez: () => Promise<number | null>, gravar: (campos: Json) => Promise<void>,
) {
  const c = await crm.contato(e.numero, e.nome);
  const conv = await crm.conversaDo(c);
  const passos = { ...e.passos };
  const feito = async (passo: string, campos: Json = {}) => {
    passos[passo] = new Date().toISOString();
    await gravar({ crm_conversa_id: conv.id, crm_passos: passos, ...campos });
  };
  let modo = "somente_nota";

  if (!passos[`nota_${e.chave}`]) {
    await crm.nota(conv.id, e.nota);
    await feito(`nota_${e.chave}`);
  }
  let campos: Json = {};
  if (temHumano(conv)) {
    campos = { crm_vendedor_id: conv.meta.assignee.id, crm_entregue_em: new Date().toISOString() };
    modo = "com_atendente";
  } else if (e.expediente) {
    const v = await vendedorDaVez();
    if (v) {
      await crm.entregar(conv.id, v);
      campos = { crm_vendedor_id: v, crm_entregue_em: new Date().toISOString() };
      modo = "entregue";
    }
  } else if (e.template && !conv.can_reply && !passos[`template_${e.chave}`]) {
    await crm.template(conv.id, e.template);
    await feito(`template_${e.chave}`);
    modo = "template";
  }
  let erroEtiqueta: string | null = null;
  if (e.etiqueta) {
    try {
      await crm.etiquetar("contacts", c.id, e.etiqueta);
      await crm.etiquetar("conversations", conv.id, e.etiqueta);
    } catch (err) { erroEtiqueta = (err instanceof Error ? err.message : String(err)).slice(0, 300); }
  }
  return { conversa: conv.id as number, modo, campos, erroEtiqueta };
}

// Abertura do Comercial: lead que chegou fora do horário e nunca respondeu vai para o vendedor. Quem conversou com a IA
// é repassado por ela, com resumo, às 8h46; a partir das 9h15 o que ela não tiver repassado também sai daqui.
export async function entregarNaAbertura(crm: CrmV2, conversaId: number, agora: Date, vendedorDaVez: () => Promise<number | null>): Promise<Json | null> {
  const conv = await crm.conversa(conversaId);
  const entregue = (id: number | null) => ({ crm_vendedor_id: id, crm_entregue_em: new Date().toISOString() });
  if (temHumano(conv)) return entregue(conv.meta.assignee.id);
  if (conv.status !== "pending") return entregue(null);
  if (horaLocal(agora).minutos < 9 * 60 + 15 && await crm.contatoFalou(conversaId)) return null;
  const v = await vendedorDaVez();
  if (!v) return null;
  await crm.entregar(conversaId, v);
  return entregue(v);
}
