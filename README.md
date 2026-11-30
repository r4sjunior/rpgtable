# 🎲 Mesa Livre

Mesa virtual de RPG **grátis**, **em português** e **sem servidor**. O Mestre abre uma sala no navegador, passa o código e os jogadores entram pelo celular ou pelo computador. A conexão é P2P via WebRTC, direto entre os navegadores: rápida e sem custo.

**Jogar:** https://rpgtable-tau.vercel.app/ (espelho no GitHub Pages: https://r4sjunior.github.io/rpgtable/)

## Recursos

- **Várias cenas**: prepare mapas à parte e leve o grupo para a próxima com um clique.
- **Mapas** com imagem própria, grade ajustável (tamanho, deslocamento, cor, unidade e regra de diagonal).
- **Tokens** com imagem, tamanho, PV, condições (🛌 🤢 💫 …), donos e camada oculta do Mestre.
- **Paredes e portas** que bloqueiam a visão e o movimento. Os jogadores abrem portas; o Mestre tranca com Alt+clique.
- **Visão dinâmica e luzes**: linha de visão calculada pelas paredes, visão no escuro, tochas nos tokens, luzes coloridas e nível de escuridão. O botão "Ver como jogador" mostra ao Mestre o que o grupo enxerga.
- **Névoa de guerra** manual: revelar e cobrir áreas.
- **Fichas** genéricas (atributos, PV, defesa, rolagens, inventário e anotações), ligadas aos tokens. Mudar o PV no token muda a ficha e vice-versa.
- **Dados completos**: `2d6+3`, `4d6kh3`, `1d20+5 vant`, `desv`, explosivos `3d6!`, rerrolagem `2d10r1`, Fate `4df`, rolagens secretas `/gr`, sussurros `/w`, `/me`.
- **Iniciativa** com rodadas e turno atual, rolagem automática com o modificador de DES.
- **Diário** com páginas privadas ou públicas e **handouts** que abrem na tela de todo mundo.
- **Templates de área** (círculo, cone, linha), **régua**, **sinalizador** (o Mestre pode puxar a vista de todos) e **desenho livre**.
- **Funciona no celular**: toque, pinça para zoom e painel inferior.
- Campanha salva automaticamente no navegador do Mestre, com **exportar/importar** em `.json`.

## Como jogar

1. O **Mestre** abre o site, digita o nome e clica em **Criar sala**.
2. Clica em **🔗 Convite** e manda o link para o grupo (ou só o código de 6 letras).
3. Os **jogadores** abrem o link, digitam o nome e entram.
4. O Mestre cria fichas, coloca tokens na cena e, com duplo clique no token, escolhe quem é o dono.

> A aba do Mestre precisa ficar aberta durante a sessão, porque é ela que hospeda a mesa. Se cair, basta reabrir com "Continuar a campanha salva": a sala volta com o mesmo código e os jogadores reconectam sozinhos.

## Login (Clerk)

No site publicado na Vercel, é preciso entrar com uma conta (e-mail ou Google) via [Clerk](https://clerk.com), integrado pelo Marketplace da Vercel.

- `api/config.js` entrega ao navegador a chave publicável (`NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`).
- Quando alguém entra na sala, o navegador do Mestre envia o token de sessão dessa pessoa para `api/verify.js`. A função confere a assinatura com as chaves públicas do Clerk (JWKS), o emissor, a validade e a origem, e devolve o ID da conta. Quem não tem sessão válida é recusado.
- A identidade de cada jogador na mesa é o ID da conta: tokens, fichas e permissões acompanham a pessoa em qualquer aparelho, e ninguém consegue se passar por outro jogador.
- Sem a chave (rodando com um servidor estático local, ou no espelho do GitHub Pages), a mesa funciona no modo convidado, sem login.

Variáveis na Vercel (criadas automaticamente por `vercel integration add clerk`): `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` e `CLERK_SECRET_KEY`. Para testar o login localmente, use `vercel dev`.

## Como funciona a conexão

- O site é 100% estático (HTML, CSS e JS puro, sem build), hospedado de graça no GitHub Pages.
- A sinalização inicial usa o servidor público gratuito do [PeerJS](https://peerjs.com/). Depois disso, todos os dados (movimentos, chat, imagens) trafegam **direto** entre os navegadores, via WebRTC.
- O navegador do Mestre é a autoridade: ele valida o que cada jogador pode fazer (mover só os próprios tokens, editar só a própria ficha etc.) e não envia rolagens secretas nem páginas privadas do diário.
- Em redes muito restritas (algumas corporativas ou de 4G), o WebRTC pode precisar de um servidor TURN. Configure em ⚙️ → Conexão. Há opções gratuitas, como o plano free da Metered ou um coturn próprio.

## Rodar localmente

Com login: `vercel dev` (depois de `vercel link` e `vercel env pull`). Sem login, qualquer servidor estático serve:

```bash
npx serve .
# ou
python -m http.server 8080
```

## Publicar o seu

- **Vercel**: importe o repositório em vercel.com/new. O `vercel.json` já está pronto (sem build) e cada push na `main` publica sozinho.
- **GitHub Pages**: ative **Settings → Pages → Source: GitHub Actions**. O workflow em `.github/workflows/pages.yml` publica a cada push na `main`.

## Licença

MIT
