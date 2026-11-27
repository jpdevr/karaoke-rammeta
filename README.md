# ![Rammeta Karaokê](docs/rammeta-banner.svg)

O Rammeta Karaokê é um projeto sem fins lucrativos, para estudo próprio e apenas diversão com os amigos. A pontuação é aproximada e pode variar bastante, não a leve muito a sério.

> [!IMPORTANT]
> Infelizmente o protótipo atual depende muito da qualidade do seu microfone, caso esteja sofrendo problemas, tente outro dispositivo ou me contate através de [suporte@jpdevr.com](mailto:suporte@jpdevr.com).

## Rodar localmente

O projeto usa React, TypeScript e Vite.

```bash
npm ci
npm run dev
```

## Como jogar

Escolha uma faixa no catálogo para ouvir a prévia. No desktop, um segundo clique na faixa selecionada ou em **Cantar agora** inicia a partida. No celular, a seleção abre o cartão da faixa por baixo, com o botão **Cantar agora**.

O modo com pontuação pede acesso ao microfone em `localhost` ou HTTPS. Durante a partida, o vocal guia toca junto com os instrumentos, no volume original em relação às outras faixas. O navegador usa o relógio da reprodução para sincronizar letra, vocal de referência e onda do microfone. A nota combina afinação, proximidade do volume relativo e acertos nos momentos em que há vocal. Use fones para reduzir a captação do acompanhamento pelo microfone.

O áudio do microfone é analisado em tempo real no navegador. O histórico guarda o tema, as faixas vistas, as partidas concluídas e a confirmação dos avisos no armazenamento local do navegador. A versão de produção também armazena o acompanhamento no cache do navegador quando possível.

## Importar faixas do Clone Hero

O importador lê `song.ini`, capa, vocal isolado, instrumentos e os tempos da letra em `notes.mid` ou `notes.chart`. Quando o chart só tem a letra, a afinação de referência é estimada a partir do vocal isolado. O script requer Python 3, FFmpeg com libopus e as dependências instaladas com `npm ci`.

Para verificar a compatibilidade de uma biblioteca e depois importar todas as faixas que passam na verificação, use os comandos abaixo com a pasta raiz das músicas. O catálogo descobre automaticamente as faixas preparadas em `src/songs/`.

```powershell
python scripts/import-clone-hero.py '<pasta Songs do Clone Hero>' src/songs --batch --scan
python scripts/import-clone-hero.py '<pasta Songs do Clone Hero>' src/songs --batch --jobs 4
```

O importador mostra quais pastas foram puladas e por quê. Para importar uma faixa individual, aponte para o diretório que contém `song.ini` e escolha uma pasta própria de saída.

```powershell
python scripts/import-clone-hero.py '<pasta que contém song.ini>' src/songs/nome-da-faixa
```

## Build e hospedagem

```bash
npm run build
npm run preview
```

A configuração `wrangler.jsonc` serve `dist/` no Cloudflare Workers Static Assets. No Cloudflare Pages, configure `npm run build` como comando de build e `dist` como diretório de saída.

