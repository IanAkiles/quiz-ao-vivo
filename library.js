'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const template = require('./tecnologia.json');
const directory = path.join(__dirname, 'quizzes');
const library = new Map([[template.id, template]]);
const limit = 12 * 1024 * 1024;

function field(value, name, max) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
    throw new Error(name + ' deve ter de 1 a ' + max + ' caracteres.');
  }
  return value.trim();
}

function validate(input) {
  const title = field(input?.title, 'Nome do quiz', 48);
  const durationSec = input.durationSec;
  if (!Number.isInteger(durationSec) || durationSec < 5 || durationSec > 300) {
    throw new Error('Escolha de 5 a 300 segundos.');
  }
  if (!Array.isArray(input.questions) || input.questions.length < 1 || input.questions.length > 36) {
    throw new Error('Cada quiz precisa de 1 a 36 perguntas.');
  }
  const questions = input.questions.map((q, index) => {
    const prefix = 'Pergunta ' + (index + 1) + ' — ';
    const text = (value, label, length) => field(value, prefix + label, length);
    const {art, correctIndex, image} = q;
    const validArt = n => Number.isInteger(n) && n >= 0 && n < 9;
    if (!validArt(art)) throw new Error(prefix + 'Escolha um tema visual.');
    if (!Array.isArray(q.options) || ![3,4].includes(q.options.length)) throw new Error(prefix + 'Alternativas inválidas.');
    const visual = q.options.length === 3;
    const options = q.options.map(option => {
      if (!visual) return text(option, 'Alternativa', 100);
      if (!validArt(option?.printIndex)) throw new Error(prefix + 'Selecione três imagens.');
      return {printIndex:option.printIndex};
    });
    const keys = options.map(o => visual ? o.printIndex : o.toLowerCase());
    if (new Set(keys).size !== keys.length) throw new Error(prefix + 'Há alternativas repetidas.');
    if (!Number.isInteger(correctIndex) || correctIndex < 0 || correctIndex >= options.length) {
      throw new Error(prefix + 'Selecione a resposta correta.');
    }
    if (image && (typeof image !== 'string' || image.length > 550000 ||
        !/^data:image\/webp;base64,UklGR[A-Za-z0-9+/]+=*$/.test(image))) {
      throw new Error(prefix + 'Imagem inválida ou grande demais.');
    }
    return {
      category:text(q.category,'Categoria',32), title:text(q.title,'Título',60),
      prompt:text(q.prompt,'Enunciado',240), options, correctIndex,
      explanation:text(q.explanation,'Explicação',450), art, image:image || null,
    };
  });
  return {title, durationSec, questions};
}

if (fs.existsSync(directory)) {
  for (const filename of fs.readdirSync(directory)) {
    if (!/^[a-f0-9-]{36}\.json$/.test(filename)) continue;
    try {
      const saved = JSON.parse(fs.readFileSync(path.join(directory,filename),'utf8'));
      const id = filename.slice(0,-5);
      library.set(id,{...validate(saved),id,revision:saved.revision});
    } catch (err) {
      console.error('Não foi possível carregar ' + filename,err.message);
    }
  }
}

function local(req) {
  const ip = req.socket.remoteAddress;
  return ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(ip) &&
    /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(req.headers.host || '');
}

function save(input) {
  const quiz = validate(input);
  const id = input.id || crypto.randomUUID();
  if (input.id && (id === template.id || !library.has(id) || library.get(id).revision !== input.revision)) {
    throw new Error('Esta versão mudou. Abra o quiz novamente ou salve uma cópia.');
  }
  const saved = {...quiz,id,revision:crypto.randomUUID()};
  fs.mkdirSync(directory,{recursive:true});
  const temp = path.join(directory,saved.revision + '.tmp');
  try {
    fs.writeFileSync(temp,JSON.stringify(saved),{flag:'wx'});
    fs.renameSync(temp,path.join(directory,id+'.json'));
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
  }
  library.set(id,saved);
  return saved;
}

async function api(req,res,url) {
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Content-Type','application/json; charset=utf-8');
  function reply(status,value) {
    res.writeHead(status);
    res.end(JSON.stringify(value));
  }
  if (!local(req) || req.headers['x-quiz-editor'] !== '1') return reply(403,{error:'Use o painel no computador do telão.'});
  if (req.method === 'GET') {
    const id = url.searchParams.get('id');
    if (!id) return reply(200,[...library.values()].map(({id,title})=>({id,title})));
    return library.has(id) ? reply(200,library.get(id)) : reply(404,{error:'Quiz não encontrado.'});
  }
  if (req.method !== 'POST' || req.headers.origin !== 'http://' + req.headers.host ||
      req.headers['content-type'] !== 'application/json') return reply(403,{error:'Origem inválida.'});
  try {
    const parts = [];
    let length = 0;
    for await (const chunk of req) {
      length += chunk.length;
      if (length > limit) return reply(413,{error:'O quiz excede 12 MB. Reduza as imagens.'});
      parts.push(chunk);
    }
    const saved = save(JSON.parse(Buffer.concat(parts).toString('utf8')));
    reply(200,{id:saved.id,revision:saved.revision});
  } catch (err) {
    reply(400,{error:err.code ? 'Falha ao gravar o quiz no disco.' : err.message});
  }
}
module.exports = {library,local,api};
