# Tech Quiz ao vivo

Quiz de tecnologia para jogar em grupo. O apresentador controla a partida no telão e cada participante responde pelo navegador do celular. A sala usa um PIN de quatro dígitos e um QR Code.

O quiz de Informática básica tem nove perguntas de 30 segundos em três blocos de três perguntas sobre hardware e software, atalhos do Windows e criação de pastas e subpastas.

## Rodar no computador do apresentador

Instale o [Node.js](https://nodejs.org/) com npm e o [Git](https://git-scm.com/). O projeto foi testado com Node.js 24.

```sh
git clone https://github.com/IanAkiles/quiz-ao-vivo.git
cd quiz-ao-vivo
npm ci
npm start
```

Depois da instalação, também é possível iniciar pelo arquivo **INICIAR QUIZ.cmd** no Windows. Mantenha a janela do servidor aberta durante a partida. As fontes, as ilustrações e a biblioteca 3D são servidas pelo próprio computador.

## Jogar na mesma rede Wi-Fi

1. Abra o [telão](http://localhost:3000/?mode=host) no computador que executa o servidor.
2. Clique em **QR Code** para exibir o convite. Os participantes podem escanear o código ou abrir o endereço que o terminal mostra para celulares e digitar o PIN.
3. Cada participante escolhe um nome e um avatar e toca em **Entrar na sala**.
4. Clique em **Iniciar partida** ou escolha um quadro da galeria para definir a primeira pergunta. O botão **Adicionar bots** permite testar com quatro jogadores simulados.
5. Após cada rodada, confira a resposta e a explicação, abra o placar e avance. No pódio, use **Baixar placar CSV** antes de iniciar outra partida.

No celular, `localhost` aponta para o próprio aparelho. Use o IP do computador. Se o convite não aparecer, abra o telão em `http://IP-DO-COMPUTADOR:3000/?mode=host`. A rede precisa permitir comunicação entre os dispositivos.

## Criar um quiz

No computador do servidor, abra [Meus quizzes](http://localhost:3000/admin). Escolha **Novo quiz** ou edite o modelo **Informática básica** e salve uma cópia.

- Cadastre de 1 a 36 perguntas e escolha de 5 a 300 segundos por rodada.
- Use quatro alternativas de texto ou três imagens da galeria. Marque a resposta correta e escreva a explicação.
- Escolha uma ilustração ou envie uma imagem PNG, JPEG ou WebP do computador.
- Para importar perguntas, baixe a [planilha de exemplo](modelo.xlsx), substitua a linha de exemplo e selecione o arquivo em **Importar perguntas do Excel**. A primeira aba deve conter as colunas abaixo, na ordem indicada.

| Categoria | Título | Pergunta | A | B | C | D | Correta | Explicação |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Arquivos | Tipos de arquivo | Qual extensão identifica uma imagem? | .txt | .png | .mp3 | .csv | B | PNG é um formato de imagem. |

A importação acrescenta as linhas ao final do quiz. Revise as perguntas, clique em **Salvar quiz** e depois em **Abrir telão**. Uma sala em andamento preserva a versão carregada na abertura.

## Regras e armazenamento

O servidor valida uma resposta por jogador a cada rodada. Quem entra durante uma pergunta começa a jogar na próxima. Cada acerto vale 500 pontos, com até 500 pontos por rapidez e até 300 por acertos consecutivos. Um erro ou o fim do tempo sem resposta zera a sequência.

O modelo está em [tecnologia.json](tecnologia.json). Os quizzes criados pelo painel ficam na pasta local `quizzes/`, excluída do Git. Faça uma cópia dessa pasta ao migrar de computador. Salas, PINs e placares ficam em memória e expiram quando o processo termina.

## Hospedagem

[Publicar no Render](https://render.com/deploy?repo=https://github.com/IanAkiles/quiz-ao-vivo)

O [render.yaml](render.yaml) configura um serviço Node.js gratuito. Após a publicação, abra `/?mode=host` no endereço HTTPS do serviço e use o QR Code para entrar pelo celular. O cliente escolhe `wss://` automaticamente. Os próximos commits exigem uma nova publicação manual para evitar reinícios durante partidas.

O servidor Node.js atende HTTP e WebSocket na mesma porta. Para hospedar, use um serviço que mantenha um processo Node.js ativo, aceite WebSocket e encaminhe o tráfego para a porta configurada em `PORT`. O GitHub Pages serve arquivos estáticos e não executa `server.js`.

| Configuração | Valor |
| --- | --- |
| Instalação | `npm ci` |
| Inicialização | `npm start` |
| Endereço de escuta | `HOST`, padrão `0.0.0.0` |
| Porta | `PORT`, padrão `3000` |
| Tempo opcional | `ROUND_SECONDS` substitui o tempo definido no quiz |

Use uma única instância para manter todos os participantes na mesma sala. O painel e a abertura de quizzes personalizados exigem acesso local pelo computador do servidor. Em uma hospedagem remota, o endereço público permite jogar o modelo de informática básica. O painel precisa de autenticação e de uma adaptação do controle de acesso para uso remoto.

O repositório contém as respostas do modelo. Para uma competição com perguntas inéditas, crie um quiz local pelo painel e mantenha a pasta de dados privada.

## Testes

```sh
npm test
```

O teste inicia um servidor temporário em uma porta livre, simula nove rodadas por WebSocket e verifica entrada tardia, reconexão, respostas duplicadas, pontuação, pódio e reinício da partida.

## Créditos

A galeria usa Three.js e as fontes DM Mono, Newsreader e Oswald. As licenças dos arquivos distribuídos estão em [assets/licenses](assets/licenses/).

## Ensaio antes da aula

No computador do telão, abra uma sala descartável e escaneie o QR Code com um celular conectado ao Wi-Fi que os alunos usarão. Entre com um nome fictício, responda uma pergunta e confira se o placar atualiza no telão. Os bots ajudam a validar as rodadas, mas não verificam o acesso dos celulares pela rede da escola. Baixe o CSV antes de reiniciar o servidor se precisar guardar o resultado da sessão.
