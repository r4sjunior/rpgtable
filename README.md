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
- **Combate**: o Mestre inicia o combate e a ordem de turnos aparece na tela de todos. Marque alvos com a mira (ou T) e ataque com as armas da ficha: o navegador do Mestre compara o acerto com a Defesa do alvo, sem mostrar a Defesa dos PdMs aos jogadores. Se acertar, quem atacou clica em **Rolar dano** (dados dobrados no crítico), e o dano sai dos PV do alvo marcado. Dano e cura também podem ser aplicados pelo painel do token, e cada mudança de PV aparece flutuando sobre o token para todos.
- **Fichas liberadas pelo Mestre**: só o Mestre cria fichas e vê todas. Ao escolher o jogador em "Liberar para", a ficha aparece para ele, que pode personalizar o personagem (nome, retrato, cor no mapa, atributos, ataques, inventário, aparência e história). Os jogadores não veem as fichas dos outros nem as dos PdMs.
- **Tokens**: o Mestre cria tokens pelo botão na barra de ferramentas (avulsos ou ligados a uma ficha, vários de uma vez, já com PV, Defesa, tamanho e donos) e apaga pelo painel do token.
- **Dados 3D**: toda rolagem joga dados 3D (d4, d6, d8, d10, d12, d20, d% e Fate) na tela de todo mundo, na cor de quem rolou e com som. Dá para mostrar sempre, só no combate ou nunca.
- **Voz em grupo**, no estilo Discord: canais de voz, mudo, ensurdecer, apertar para falar ou detecção de voz, sensibilidade, volume por pessoa e indicador de quem fala (também no token). O Mestre pode silenciar alguém.
- **Chat com canais** (#mesa, #fora-do-jogo e os que o Mestre criar), sussurros, respostas, reações, edição, apagar, @menções com aviso, imagens (colar ou anexar), "digitando…" e formatação (**negrito**, *itálico*, `código`, ||spoiler||).
- **Música para todos**: qualquer um cola um link de música ou playlist na fila. YouTube, YouTube Music, SoundCloud, Spotify e arquivos de áudio tocam sincronizados (play, pausa e posição). Deezer, Apple Music, Tidal e Mixcloud aparecem como player embutido. O volume é de cada um.
- **Discord**: o Mestre pode mandar rolagens, ataques e turnos para um canal do Discord por webhook.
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

## Servidor de tempo real (Render)

Para a conexão não cair, a mesa usa um servidor próprio e gratuito no [Render](https://render.com), na pasta `server/`:

- `/ws`: repassa as mensagens entre o Mestre e os jogadores. Sem NAT nem servidor público do PeerJS no caminho, a conexão fica bem mais estável. Se o servidor ou a aba do Mestre caírem, todo mundo reconecta sozinho na mesma sala.
- `/peerjs`: sinalização própria para a voz (o áudio continua indo direto entre os navegadores).
- O navegador do Mestre continua sendo a autoridade: o servidor só repassa e não guarda nada.

**Publicar:** no Render, clique em **New → Blueprint** e escolha este repositório. O `render.yaml` cria o serviço `mesa-livre-realtime` no plano grátis. Se o endereço final não for `https://mesa-livre-realtime.onrender.com`, cadastre-o na Vercel na variável `REALTIME_URL`.

No plano grátis, o servidor dorme depois de 15 minutos sem uso, e a primeira entrada pode levar até 1 minuto. O site já começa a acordá-lo assim que a página abre. Se o servidor não estiver disponível, a mesa usa a conexão direta (P2P) como antes.

## Funções na Vercel

- `api/verify.js`: confere o login de quem entra na sala.
- `api/oembed.js`: busca título e capa dos links de música (YouTube, Spotify, SoundCloud, Deezer, Mixcloud, Tidal).
- `api/discord.js`: repassa mensagens só para URLs de webhook do Discord, e só quando o pedido vem do próprio site.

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
