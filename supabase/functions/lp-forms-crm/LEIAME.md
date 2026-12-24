# lp-forms-crm

Leva os leads dos formulários (LP e Meta) ao CRM da ChatClean e à planilha do Google. Roda a cada minuto pelo pg_cron.

- `index.ts`: filas, montagem da nota, planilha e o envio pela plataforma antiga (beta).
- `crm-v2.ts`: envio pela plataforma nova (chat.chatclean.com.br). Entra em uso quando o segredo `CHATCLEAN_V2_TOKEN` existe. Apagar o segredo volta para a beta.
- `crm-v2.test.ts`: `deno test supabase/functions/lp-forms-crm/`.

## Como publicar

A versão publicada no Supabase tem só duas linhas úteis: o endereço da planilha (privado, este repositório é público) e a importação deste `index.ts` num commit fixo:

```ts
// padrao.ts
(globalThis as Record<string, unknown>).PLANILHA_URL_PADRAO = "<endereço da planilha>";
// index.ts
import "./padrao.ts";
import "https://raw.githubusercontent.com/Chat-Clean/lp-growth/<commit>/supabase/functions/lp-forms-crm/index.ts";
```

Para publicar uma mudança: commit e push, e publicar de novo com o commit novo (`verify_jwt` desligado). O `supabase functions deploy` direto também funciona se o segredo `PLANILHA_WEBHOOK_URL` estiver configurado.
