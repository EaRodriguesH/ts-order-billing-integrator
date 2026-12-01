# TS Order-Billing Integrator — Retry, Zod & Testes Offline

Integrador em **Node.js + TypeScript** que sincroniza pedidos pendentes de uma API de loja fictícia (mock) para uma API de cobrança fictícia (mock), sem chamadas a serviços reais pagos, aplicando:
- **Validação estrita com `zod`** nos pedidos de entrada e nas respostas da API de cobrança;
- **Timeout explícito (`AbortController`) e retry com backoff exponencial** para falhas transitórias (`5xx`, `429` respeitando `Retry-After`, timeouts e erros de rede), sem retentar erros `4xx` definitivos (`400`, `422`);
- **Idempotência** no envio de cobranças via cabeçalho `Idempotency-Key: order:<orderId>` e valores monetários em centavos inteiros;
- **Isolamento de falhas por item no lote**: um pedido inválido ou rejeitado é registrado no relatório (`failed`) sem interromper o restante do lote;
- **Testes 100% offline com `vitest`** usando servidores HTTP locais (`node:http`).

## Como rodar

Pré-requisito: **Node.js 20+**.

```bash
npm install
npm run build
npm test
```

Para executar uma demonstração local completa (sobe servidores mock locais de loja e cobrança e imprime o relatório JSON):

```bash
npm run demo
```

## Decisões técnicas e limitações assumidas

- **`fetch` nativo do Node.js + `zod`**: reduz dependências externas e mantém tipagem de ponta a ponta com validação em tempo de execução.
- **Erros tipados (`retryable: true | false`)**: separa falhas de contrato/validação (`VALIDATION_ERROR`, `HTTP_422`) de falhas transitórias (`HTTP_503`, `HTTP_429`, `TIMEOUT`).
- **Limitações assumidas**: processamento sequencial em memória para clareza do exemplo; em produção com alto volume, recomenda-se controle de concorrência limitada, persistência de checkpoint e fila externa.

## Nota de autoria

Projeto de portfólio desenvolvido com apoio de IA e revisado pelo Eric.

## Licença

MIT — ver [LICENSE](LICENSE).
