# PET-SOS

MVP em desenvolvimento para um petshop: cadastro de clientes e pets, agenda com disponibilidade transacional e controle inicial de recebíveis/caixa. O repositório mantém API e aplicativo no mesmo monorepo.

## Requisitos locais

- Node.js 24 LTS ou 26 LTS.
- PostgreSQL 16.
- Android Studio para executar no Android; Xcode 26.4+ em macOS para iOS (requisito do Expo SDK instalado).

## Iniciar a API

1. Copie `.env.example` para `.env` e altere os segredos JWT para valores aleatórios independentes com pelo menos 32 caracteres.
2. Inicie o banco com `docker compose up -d postgres`.
3. Instale as versões fixadas pelo lockfile: `npm ci`.
4. Gere o cliente Prisma: `npm run db:generate`.
5. Aplique as migrations: `npm run db:migrate`.
6. Crie o proprietário com variáveis de ambiente `ADMIN_EMAIL`, `ADMIN_PASSWORD` (mínimo de 12 caracteres), `ADMIN_NAME` e `ADMIN_PHONE`, depois execute `npm run db:admin`.
7. Inicie a API: `npm run dev:api`.

`GET /health` verifica a disponibilidade da API. O contrato inicial pode ser consultado em `/openapi.json`. A API usa `/api/v1` para as rotas de negócio. Configure o catálogo e o expediente pela API autenticada antes de abrir reservas; não há preços nem horários comerciais presumidos no banco.

## Iniciar o aplicativo

Defina `EXPO_PUBLIC_API_URL` no ambiente do Expo. No emulador Android, use `http://10.0.2.2:4000/api/v1`; em um aparelho físico, use o IP local do computador na mesma rede. Execute `npm --workspace mobile run start`. Para gerar um cliente nativo, instale Android Studio/Xcode e use `npm --workspace mobile run android` ou `npm --workspace mobile run ios`.

O SDK é Expo 58 / React Native 0.88 conforme a matriz oficial de compatibilidade do Expo. O arquivo `package-lock.json` fixa a resolução das dependências. Node 24 LTS é a versão de referência para CI.

## Verificações

- `npm run lint`
- `npm run typecheck`
- `npm test`
- `npm run build:api`

Os testes atualmente cobrem regras puras de intervalo e conversão de fuso. Testes de concorrência, integridade financeira e isolamento com PostgreSQL, testes de interface nativa e smoke test em dispositivo continuam pendentes e são necessários antes de tratar o MVP como pronto.

## Estado funcional e limitações atuais

Implementado nesta base: registro/login de cliente, refresh rotativo e logout, isolamento dos pets e da agenda do cliente, configuração do catálogo, clientes e pets, configuração inicial de expediente/estações, consulta de disponibilidade, reserva com idempotência e lock transacional global, remarcação/cancelamento auditados, conclusão com cobrança à vista ou a marcar, pagamentos parciais, estorno básico, contas a pagar, livro de caixa e resumo administrativo.

Ainda não implementado: fluxo de recuperação de senha por e-mail; notificações; fluxo móvel completo de cadastro e reserva; quadro diário/semanal com post-its e drag-and-drop; cobrança periódica/faturas e pacotes; reversão de baixa de contas; recorrências de agenda/despesas; fechamento diário do caixa; exportações CSV/PDF; backup automatizado e restauração testada; documentação OpenAPI completa; métricas/telemetria; testes integrados de concorrência e revisão de segurança independente. O aplicativo móvel atual é uma tela inicial de login e consulta dos atendimentos do dia, não cobre as jornadas inteiras de cliente e administração.

Valores usam centavos inteiros. Reservas canceladas ficam no histórico sem integrar os estados Agendado/Pendente/Concluído. O bloqueio transacional depende de todos os escritores de agenda obterem lock na linha singleton de `shop_settings`; mantenha esse padrão ao adicionar operações. O MVP não substitui contabilidade fiscal, emissão de nota ou conciliação bancária.
