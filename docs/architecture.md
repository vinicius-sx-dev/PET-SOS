# Arquitetura e decisões do PET-SOS

## Estrutura

- `mobile/`: Expo SDK 58, React Native 0.88, TypeScript, Expo Router, TanStack Query e SecureStore.
- `backend/`: Express 5, TypeScript, Zod, Prisma ORM 7 e PostgreSQL 16.
- `backend/prisma/schema.prisma`: dados relacionais e migrações versionadas.
- `docker-compose.yml`: banco PostgreSQL local.

O sistema é um monólito modular. A API determina permissões, valores, disponibilidade e transições. O aplicativo não calcula preço nem confirma disponibilidade por conta própria.

## Concorrência da agenda

Toda operação que altera disponibilidade obtém `SELECT id FROM shop_settings WHERE id = 1 FOR UPDATE` dentro da transação serializável. A migration cria a linha singleton antes do tráfego. Reserva, remarcação, cancelamento, criação de bloqueios e atualização de configuração passam pelo mesmo lock. A disponibilidade retornada ao cliente é apenas uma consulta; a reserva é recalculada na transação de escrita. Intervalos usam a condição de sobreposição `início < fim_existente && fim > início`, permitindo atendimentos adjacentes. A estação precisa estar livre durante toda a duração e dentro do expediente.

O custo dessa estratégia é serializar operações de agenda do estabelecimento. É uma escolha simples e segura para o primeiro petshop e pode ser substituída por locks por dia/estação após testes de concorrência e medição. Não remova o lock global sem alterar também as proteções contra corridas com bloqueios e mudanças de expediente.

## Autenticação e acesso

Senhas são armazenadas com bcrypt. O access token é curto; refresh tokens são aleatórios, armazenados como hash e rotacionados. Reutilização revoga a família de sessão. Clientes só consultam pets, agenda e cobranças próprias; a role nunca vem do formulário público. O primeiro proprietário é criado por comando com credenciais injetadas pelo ambiente. Em produção, use HTTPS e segredos externos ao repositório.

## Situação financeira

Valores monetários são centavos inteiros. Concluir um atendimento cria um recebível uma única vez; registrar pagamento cria movimento de caixa apenas pelo valor recebido. Conta a pagar só afeta caixa ao registrar uma baixa. Estorno é um evento de compensação e mantém o registro original. Pagamentos de cartão são confirmação manual e não fazem conciliação de taxas.

## Decisões explícitas

- Não há preços, expediente, políticas comerciais ou cobertura de pacote reais pré-cadastrados.
- A migration inicia com uma estação ativa para permitir a configuração; não define horários de funcionamento.
- São aceitos somente os três códigos fixos de serviço `BATH`, `GROOM` e `BATH_GROOM`.
- `PENDING` é calculado na leitura quando o início do atendimento chegou e ainda não há conclusão.
- Cancelamento é armazenado em campos próprios e não é status de atendimento.
- `CASH_ON_COMPLETION` e `PAY_LATER` têm suporte operacional inicial; acordos periódicos e pacotes ainda não têm fluxo de fechamento implementado.

## Pendências para declarar o MVP pronto

Ver a seção “Estado funcional e limitações atuais” do README. Em especial: testes de PostgreSQL concorrente, auditoria de isolamento, telas completas de administração e cliente, cobranças periódicas, exportações, backup/restauração e smoke tests em Android/iOS.
