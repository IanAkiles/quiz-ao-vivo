'use strict';

const $ = id => document.getElementById(id);
const artNames = ['Processador','Roteador','Robô','Teclado','Página web','Nuvem','Banco de dados','Monitor','Cadeado'];
const artOptions = () => artNames.map((name, i) => new Option(name, i));
$('art').replaceChildren(...artOptions());

let quiz;
let current = 0;
let dirty = false;
let busy = false;

function status(message, error = false) {
  $('status').textContent = message;
  $('status').classList.toggle('error', error);
}
function controls() {
  $('editor').disabled = busy || !quiz;
  $('question').inert = busy;
  $('add').disabled = busy || !quiz || quiz.questions.length >= 36;
  $('save').disabled = busy || !dirty || !quiz?.questions.length;
  $('save').textContent = quiz?.id === 'tecnologia' ? 'Salvar como cópia' : 'Salvar quiz';
  const canPlay = !busy && !dirty && quiz?.id;
  $('play').setAttribute('aria-disabled',String(!canPlay));
  if (canPlay) $('play').href = '/?mode=host&quiz=' + quiz.id;
  else $('play').removeAttribute('href');
}
function changed() {
  dirty = true;
  controls();
  status('Alterações pendentes. Salve antes de abrir um novo telão.');
}
window.addEventListener('beforeunload', event => {
  if (dirty) { event.preventDefault(); event.returnValue = ''; }
});
async function task(fn) {
  if (busy) return;
  busy = true;
  controls();
  try { await fn(); }
  catch (err) { status(err.message,true); }
  finally { busy = false; controls(); }
}
async function request(query = '', data) {
  const response = await fetch('/api/quizzes' + query,{
    method:data ? 'POST' : 'GET',
    headers:{'X-Quiz-Editor':'1','Content-Type':'application/json'},
    body:data ? JSON.stringify(data) : undefined,
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Falha ao acessar a biblioteca.');
  return result;
}
function blank() {
  return {category:'',title:'',prompt:'',options:['','','',''],correctIndex:-1,explanation:'',art:0};
}
function list() {
  const count = quiz.questions.length;
  $('counter').textContent = count + ' / 36 perguntas';
  $('items').replaceChildren(...quiz.questions.map((q,i)=>{
    const button = document.createElement('button');
    button.textContent = (i+1) + '. ' + (q.title || q.prompt || 'Nova pergunta');
    button.setAttribute('aria-current', String(current === i));
    button.onclick = () => show(i);
    return button;
  }));
}
function preview(q) {
  const style = $('preview').style;
  style.backgroundImage = q.image ? 'url("' + q.image + '")' : 'url("/assets/tech.png")';
  style.backgroundPosition = q.image ? 'center' : (q.art%3)*50 + '% ' + Math.floor(q.art/3)*50 + '%';
  style.backgroundSize = q.image ? 'contain' : '300% 300%';
  style.backgroundRepeat = 'no-repeat';
  $('clear').hidden = !q.image;
  $('art').disabled = Boolean(q.image);
}
function show(i) {
  current = i;
  list();
  controls();
  const q = quiz.questions[i];
  $('question').hidden = !q;
  if (!q) return;
  $('heading').textContent = 'Pergunta ' + (i+1);
  for (const [id,key] of Object.entries({category:'category',caption:'title',prompt:'prompt',explanation:'explanation'})) {
    $(id).value = q[key];
    $(id).oninput = () => {
      q[key] = $(id).value;
      if (key === 'title' || key === 'prompt') list();
      changed();
    };
  }
  $('art').value = q.art;
  $('art').onchange = () => { q.art = Number($('art').value); preview(q); changed(); };
  $('file').value = '';
  $('clear').onclick = () => { q.image = null; $('file').value = ''; preview(q); changed(); };
  preview(q);
  const visual = q.options.length === 3;
  $('format').value = visual ? 'visual' : 'text';
  $('options').replaceChildren(...q.options.map((value,index)=>{
    const row = document.createElement('div');
    row.className = 'choice';
    const letter = 'ABCD'[index];
    const label = document.createElement('label');
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'correct';
    radio.checked = q.correctIndex === index;
    radio.onchange = () => { q.correctIndex = index; changed(); };
    label.append(radio,letter);
    const input = document.createElement(visual ? 'select' : 'input');
    input.setAttribute('aria-label','Alternativa ' + letter);
    if (visual) input.replaceChildren(...artOptions());
    else input.maxLength = 100;
    input.value = visual ? value.printIndex : value;
    input.oninput = () => {
      q.options[index] = visual ? {printIndex:Number(input.value)} : input.value;
      changed();
    };
    row.append(label,input);
    return row;
  }));
}
function edit(data) {
  quiz = data;
  dirty = !data.id;
  if (!$('library').querySelector('option[value=""]') && dirty) {
    $('library').add(new Option('Novo quiz',''));
  }
  $('library').value = data.id || '';
  $('title').value = data.title;
  $('time').value = data.durationSec;
  show(0);
  status(data.id === 'tecnologia' ? 'Modelo original. Suas alterações serão salvas em uma cópia.' :
    dirty ? 'Adicione uma pergunta ou importe uma planilha.' : 'Quiz salvo neste computador.');
}
async function library() {
  const data = await request();
  $('library').replaceChildren(...data.map(q => new Option(q.title,q.id)));
}
function discard() {
  return !dirty || confirm('Descartar alterações ainda não salvas?');
}
$('library').onchange = () => {
  const id = $('library').value;
  $('library').value = quiz.id || '';
  if (!id || !discard()) return;
  task(async () => edit(await request('?id='+id)));
};
$('new').onclick = () => {
  if (discard()) edit({title:'',durationSec:30,questions:[]});
};
$('copy').onclick = () => {
  edit({title:(quiz.title.slice(0,38) + ' · cópia'),durationSec:quiz.durationSec,questions:structuredClone(quiz.questions)});
  changed();
};
$('title').oninput = () => { quiz.title = $('title').value; changed(); };
$('time').oninput = () => { quiz.durationSec = Number($('time').value); changed(); };
$('add').onclick = () => {
  quiz.questions.push(blank());
  show(quiz.questions.length-1);
  changed();
  $('category').focus();
};
$('remove').onclick = () => {
  if (!confirm('Excluir esta pergunta do rascunho?')) return;
  quiz.questions.splice(current,1);
  show(Math.max(0,Math.min(current,quiz.questions.length-1)));
  changed();
};
$('format').onchange = () => {
  const q = quiz.questions[current];
  if (!confirm('Trocar o formato e substituir as alternativas desta pergunta?')) {
    $('format').value = q.options.length === 3 ? 'visual' : 'text';
    return;
  }
  q.options = $('format').value === 'visual' ? [0,1,2].map(printIndex=>({printIndex})) : blank().options;
  q.correctIndex = -1;
  show(current);
  changed();
};
$('file').onchange = () => task(async () => {
  const file = $('file').files[0];
  if (!file) return;
  const q = quiz.questions[current];
  if (file.size > 10000000 || !['image/jpeg','image/png','image/webp'].includes(file.type)) {
    throw new Error('Escolha uma imagem PNG, JPEG ou WebP de até 10 MB.');
  }
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  const scale = Math.min(1,900 / Math.max(bitmap.width,bitmap.height));
  canvas.width = Math.max(1, Math.round(bitmap.width*scale));
  canvas.height = Math.max(1, Math.round(bitmap.height*scale));
  canvas.getContext('2d').drawImage(bitmap,0,0,canvas.width,canvas.height);
  bitmap.close();
  const image = canvas.toDataURL('image/webp',0.82);
  if (image.length > 550000) throw new Error('Escolha uma imagem menor.');
  q.image = image;
  if (q === quiz.questions[current]) preview(q);
  changed();
});
$('excel').onchange = () => task(async () => {
  const file = $('excel').files[0];
  $('excel').value = '';
  if (!file) return;
  if (file.size > 3000000) throw new Error('Use uma planilha .xlsx de até 3 MB.');
  const [header,...rows] = await readXlsxFile(file);
  const normalize = value => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toLowerCase();
  if (header?.map(normalize).join('|') !== 'categoria|titulo|pergunta|a|b|c|d|correta|explicacao') {
    throw new Error('Confira os nove cabeçalhos e a ordem das colunas.');
  }
  const start = quiz.questions.length;
  if (!rows.length || rows.length + start > 36) throw new Error('A importação deve resultar em 1 a 36 perguntas.');
  const questions = rows.map((row,i)=>{
    const cells = row.map(value=>String(value ?? '').trim());
    const correctIndex = ['A','B','C','D'].indexOf(cells[7]?.toUpperCase());
    if (correctIndex < 0 || cells.length !== 9 || cells.some(v=>!v)) {
      throw new Error('Confira os campos e o gabarito da linha ' + (i+2) + '.');
    }
    return {category:cells[0],title:cells[1],prompt:cells[2],options:cells.slice(3,7),
      correctIndex,explanation:cells[8],art:(start+i)%9};
  });
  quiz.questions.push(...questions);
  show(start);
  changed();
  status(questions.length + ' pergunta(s) importada(s). Revise e salve.');
});
$('save').onclick = () => task(async () => {
  const data = {...quiz};
  if (data.id === 'tecnologia') {
    delete data.id;
    if (data.title === 'Tecnologia') data.title = 'Tecnologia · cópia';
  }
  const saved = await request('',data);
  Object.assign(quiz,saved,{title:data.title});
  dirty = false;
  $('title').value = quiz.title;
  await library();
  $('library').value = quiz.id;
  status('Quiz salvo. Abra o telão para iniciar uma nova sala.');
});
task(async () => {
  await library();
  edit(await request('?id=tecnologia'));
});
