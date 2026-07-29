# paxtu

Script de automação (Playwright) para extrair dados de associados do sistema
[Paxtu](https://paxtu.escoteiros.org.br) (sistema de gestão de grupos escoteiros).

Atualmente extrai, para cada associado de um Ramo (Lobinho, Escoteiro, Sênior
ou Pioneiro — escolhido por parâmetro):

- Nome (primeiro nome + inicial do sobrenome, ex: `"Caio B."`)
- Especialidades conquistadas, com os itens de cada uma (descrição, data, se está concluído)

Cada associado processado é salvo como um arquivo JSON separado em
`output/<Ramo>/associado_N.json`.

## Requisitos

- Node.js
- Uma conta com acesso ao Paxtu do seu grupo

## Instalação

```bash
npm install
```

## Uso

### 1. Gerar a sessão (só precisa fazer isso quando não tiver sessão salva, ou quando ela expirar)

```bash
node -e "require('./paxtu.js').generateSession()"
```

Isso abre um browser de verdade. Faça login manualmente na janela que abrir.
Depois que o login for concluído (a página `main.do` carregar), a sessão é
salva em `paxtu-session.json` e o browser fecha sozinho.

> Se o `node paxtu.js` falhar dizendo que a sessão expirou/está inválida,
> repita este passo.

### 2. Rodar a extração

```bash
node paxtu.js <ramo>
```

Se não existir `paxtu-session.json`, o próprio `run()` chama `generateSession()`
automaticamente antes de continuar.

O script:
1. Abre o Paxtu e navega até **Associado → Dados dos Associados**.
2. Aplica o filtro **Ramo = Sênior**.
3. Para cada associado da lista (com paginação automática), abre o registro,
   extrai o nome e as especialidades, salva em `output/associado_N.json` e
   volta para a lista.

O progresso é logado no terminal (`[STEP]`, `[OK]`, `[ERRO]`, `[AVISO]`,
`[ASSOCIADO N] Nome`).

## Configuração

Tudo fica no topo de `paxtu.js`:

| Constante | Descrição |
|---|---|
| `BASE_URL` | URL do sistema Paxtu |
| `SESSION_FILE` | Onde a sessão fica salva (não versionar — contém cookie de login) |
| `TEST_MODE` | `true` processa só o primeiro associado da lista; `false` processa todos |
| `OUTPUT_DIR` | Pasta de saída dos JSONs |

O filtro de Ramo está fixo em "Sênior" (`setFiltroRamoSenior`) — para outro
Ramo, ajustar o texto buscado nessa função.

## Estrutura do projeto

```
paxtu.js              # script inteiro: sessão, navegação, extração
paxtu-session.json     # sessão salva (gerado por generateSession, git-ignored)
output/                # um JSON por associado processado (git-ignored)
```

## Notas / limitações conhecidas

- O Paxtu é uma aplicação legada (GWT + ExtJS); os seletores usados são
  específicos dessa versão da interface e podem quebrar se o sistema for
  atualizado.
- A extração de especialidades espera ativamente a grid carregar antes de
  desistir (até 10s) — se aparecer `[AVISO] extractEspecialidades: 0 linhas...`
  no log, pode ser um associado que realmente não tem especialidades, ou a
  grid não carregou a tempo (nesse caso, rodar de novo costuma resolver).
- `TEST_MODE = false` processa a lista inteira — isso pode demorar bastante
  dependendo de quantos associados houver.
