// deno test supabase/functions/lp-forms-crm/
import { comercialAtende, criarCrmV2, entregarNaAbertura, enviarLead, type Envio, type Json, nucleo } from "./crm-v2.ts";

function igual(a: unknown, b: unknown) {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`esperado ${JSON.stringify(b)}, veio ${JSON.stringify(a)}`);
}

// CRM de mentira: guarda as escritas e responde como a API.
function crmFalso(op: { contatos?: Json[]; conversas?: Json[]; conversa?: Json; mensagens?: Json[]; falhar?: string } = {}) {
  const escritas: { rota: string; corpo: Json }[] = [];
  const etiquetas: Record<string, string[]> = { "contacts/42/labels": ["cliente-ativo"] };
  const fetchFn = ((url: string, init: RequestInit) => {
    const rota = String(url).split("/accounts/56972/")[1];
    const corpo = init.body ? JSON.parse(String(init.body)) : {};
    const ok = (j: unknown) => Promise.resolve(new Response(JSON.stringify(j)));
    if (init.method === "POST") {
      if (op.falhar && rota.includes(op.falhar)) return Promise.resolve(new Response("erro", { status: 500 }));
      escritas.push({ rota, corpo });
      if (rota === "contacts") return ok({ payload: { contact: { id: 42, contact_inboxes: [] } } });
      if (rota === "conversations") return ok({ id: 900, inbox_id: 76, status: "pending", can_reply: false, meta: { assignee: { id: 13 }, assignee_type: "AgentBot" } });
      if (rota.endsWith("labels")) return ok({ payload: etiquetas[rota] = corpo.labels });
      return ok({ id: 1 });
    }
    if (rota.startsWith("contacts/search")) return ok({ payload: op.contatos ?? [] });
    if (rota === "contacts/42/conversations") return ok({ payload: op.conversas ?? [] });
    if (rota.endsWith("labels")) return ok({ payload: etiquetas[rota] ?? [] });
    if (rota.endsWith("messages")) return ok({ payload: op.mensagens ?? [] });
    return ok(op.conversa ?? {});
  }) as unknown as typeof fetch;
  return { escritas, crm: criarCrmV2({ url: "https://crm.teste", conta: 56972, canal: 76, token: "t", fetchFn }) };
}
const envio = (x: Partial<Envio> = {}): Envio => ({
  numero: "5584999990000", nome: "Maria", nota: "NOTA", chave: "complete", etiqueta: "lead-lp-forms", passos: {}, expediente: false,
  template: { nome: "comercialretomada2", params: ["Maria", "x", "24/12"], texto: "Olá Maria" }, ...x,
});
const CONTATO = { id: 42, phone_number: "+558499990000", contact_inboxes: [{ inbox: { id: 76 }, source_id: "558499990000" }] };
const rotas = (e: { rota: string }[]) => e.map((x) => x.rota);

Deno.test("expediente: 8h46 às 18h00 de dia útil, fora feriado", () => {
  const em = (iso: string, f = "") => comercialAtende(new Date(iso), f);
  igual([em("2026-12-24T11:45:00Z"), em("2026-12-24T11:46:00Z"), em("2026-12-24T21:00:00Z"), em("2026-12-24T21:01:00Z")], [false, true, true, false]);
  igual([em("2026-12-25T13:00:00Z"), em("2026-12-26T13:00:00Z"), em("2026-12-28T13:00:00Z"), em("2026-12-28T13:00:00Z", "12-28=Folga")], [false, false, true, false]);
});

Deno.test("fora do horário: cria contato e conversa, nota, template e etiquetas, sem vendedor", async () => {
  const { crm, escritas } = crmFalso();
  const r = await enviarLead(crm, envio(), () => { throw new Error("não devia pedir vendedor"); }, async () => {});
  igual(rotas(escritas), ["contacts", "conversations", "conversations/900/messages", "conversations/900/messages", "contacts/42/labels", "conversations/900/labels"]);
  igual(escritas[2].corpo.private, true);
  igual(escritas[3].corpo.template_params, { name: "comercialretomada2", category: "UTILITY", language: "pt_BR", processed_params: { body: { "1": "Maria", "2": "x", "3": "24/12" } } });
  igual(escritas[4].corpo.labels, ["cliente-ativo", "lead-lp-forms"]);
  igual([r.modo, r.erroEtiqueta], ["template", null]);
});

Deno.test("no expediente: contato achado sem o 9, dono antes de abrir, nenhum template", async () => {
  const { crm, escritas } = crmFalso({ contatos: [CONTATO] });
  const r = await enviarLead(crm, envio({ expediente: true }), async () => 13, async () => {});
  igual(rotas(escritas).slice(0, 4), ["conversations", "conversations/900/messages", "conversations/900/assignments", "conversations/900/toggle_status"]);
  igual(escritas[0].corpo.source_id, "558499990000");
  igual([r.modo, r.campos.crm_vendedor_id], ["entregue", 13]);
});

Deno.test("lead que já está conversando recebe só a nota", async () => {
  const { crm, escritas } = crmFalso({ contatos: [CONTATO], conversas: [{ id: 577, inbox_id: 76, status: "pending", can_reply: true, meta: {} }] });
  const r = await enviarLead(crm, envio(), async () => 13, async () => {});
  igual(escritas.filter((e) => e.rota.endsWith("messages")).length, 1);
  igual([r.conversa, r.modo], [577, "somente_nota"]);
});

Deno.test("conversa com atendente humano não troca de dono", async () => {
  const { crm, escritas } = crmFalso({ contatos: [CONTATO], conversas: [{ id: 5, inbox_id: 76, status: "open", can_reply: true, meta: { assignee: { id: 14 }, assignee_type: "User" } }] });
  const r = await enviarLead(crm, envio({ expediente: true }), async () => 13, async () => {});
  igual(rotas(escritas).some((x) => x.endsWith("assignments")), false);
  igual(r.campos.crm_vendedor_id, 14);
});

Deno.test("nova tentativa não repete nota nem template", async () => {
  const gravados: Json[] = [];
  const a = crmFalso({ contatos: [CONTATO], falhar: "assignments" });
  let falhou = false;
  try { await enviarLead(a.crm, envio({ expediente: true }), async () => 13, async (c) => { gravados.push(c); }); } catch { falhou = true; }
  igual([falhou, gravados.length], [true, 1]);
  const b = crmFalso({ contatos: [CONTATO] });
  await enviarLead(b.crm, envio({ expediente: true, passos: gravados[0].crm_passos }), async () => 13, async () => {});
  igual(b.escritas.filter((e) => e.rota.endsWith("messages")).length, 0);
});

Deno.test("abertura: quem não respondeu vai ao vendedor; quem falou com a IA espera por ela até 9h15", async () => {
  const pend = { status: "pending", meta: { assignee: { id: 13 }, assignee_type: "AgentBot" } };
  const cedo = new Date("2026-12-28T11:47:00Z"), tarde = new Date("2026-12-28T12:15:00Z");
  const calado = crmFalso({ conversa: pend });
  igual((await entregarNaAbertura(calado.crm, 1, cedo, async () => 14))?.crm_vendedor_id, 14);
  const falou = crmFalso({ conversa: pend, mensagens: [{ message_type: 0 }] });
  igual(await entregarNaAbertura(falou.crm, 1, cedo, async () => 14), null);
  igual((await entregarNaAbertura(falou.crm, 1, tarde, async () => 14))?.crm_vendedor_id, 14);
  const aberta = crmFalso({ conversa: { status: "open", meta: {} } });
  igual([(await entregarNaAbertura(aberta.crm, 1, cedo, async () => 14))?.crm_vendedor_id, aberta.escritas.length], [null, 0]);
});

Deno.test("celular com e sem o 9 é a mesma pessoa", () => igual(nucleo("+55 84 99999-0000"), nucleo("558499990000")));
