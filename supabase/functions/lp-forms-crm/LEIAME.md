# lp-forms-crm

Leva os leads dos formulários (LP e Meta) ao CRM da ChatClean. Roda a cada minuto pelo pg_cron.

- `index.ts`: filas, montagem da nota e o envio pela plataforma antiga (beta).
- `crm-v2.ts`: envio pela plataforma nova (chat.chatclean.com.br). Entra em uso quando o segredo `CHATCLEAN_V2_TOKEN` existe. Apagar o segredo volta para a beta.
- `crm-v2.test.ts`: `deno test supabase/functions/lp-forms-crm/`.

## Como publicar

A versão publicada no Supabase só importa este `index.ts` num commit fixo:

```ts
import "https://raw.githubusercontent.com/Chat-Clean/lp-growth/<commit>/supabase/functions/lp-forms-crm/index.ts";
```

Para publicar uma mudança: commit e push, e publicar de novo com o commit novo (`verify_jwt` desligado).

## O que saiu em 24/12/2026

O webhook da Growth (Nyxelfy) e o envio de cada lead para a planilha do Google (via n8n). As colunas e views `nyxelfy_*` do banco, que controlavam esses envios, ficaram sem uso.
