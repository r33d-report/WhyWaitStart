'use strict';

const $ = selector => document.querySelector(selector);
const sessionKey = 'wws_student_session';
const verifierKey = 'wws_student_pkce';
let session;
let currentCourse;
let lessons = [];
let completed = new Set();
let selection = 0;
let viewId = 0;

function status(message = '') {
  $('#learning-status').textContent = message;
}

function view(name) {
  for (const [key, id] of Object.entries({signin:'#sign-in-panel', library:'#student-library', player:'#student-player'})) {
    $(id).hidden = key !== name;
  }
  $('#sign-out').hidden = !session;
}

function readStorage(storage, key) {
  try { return JSON.parse(storage.getItem(key)); } catch { return null; }
}

function saveSession(data) {
  session = {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_at: Date.now() + Number(data.expires_in || 3600) * 1000,
  };
  sessionStorage.setItem(sessionKey, JSON.stringify(session));
}

function resetSession() {
  viewId++;
  $('#student-files').replaceChildren();
  $('#student-courses').replaceChildren();
  sessionStorage.removeItem(sessionKey);
  session = null;
  view('signin');
}

function base64Url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function requestLink(email) {
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  const redirect = location.origin + '/learn';
  const previous = localStorage.getItem(verifierKey);
  localStorage.setItem(verifierKey, JSON.stringify({verifier, expiresAt: Date.now() + 15 * 60 * 1000}));
  try {
    await WWS.request('/auth/v1/otp?redirect_to=' + encodeURIComponent(redirect), {
      method:'POST',
      body:{ email, create_user:true, code_challenge:base64Url(new Uint8Array(hash)), code_challenge_method:'s256' },
    });
  } catch (error) {
    if (readStorage(localStorage, verifierKey)?.verifier === verifier) {
      if (previous) localStorage.setItem(verifierKey, previous);
      else localStorage.removeItem(verifierKey);
    }
    throw error;
  }
}

async function finishSignIn() {
  const url = new URL(location.href);
  const code = url.searchParams.get('code');
  const authError = url.searchParams.has('error') || new URLSearchParams(url.hash.slice(1)).has('error');
  if (code || authError || url.hash) history.replaceState(null, '', '/learn');
  if (authError) throw Error('That sign-in link could not be used. Request a fresh link here.');
  if (!code) return;
  const pending = readStorage(localStorage, verifierKey);
  if (!pending?.verifier || pending.expiresAt < Date.now()) {
    throw Error('Open the sign-in link in the browser where you requested it, or request a new link.');
  }
  const data = await WWS.request('/auth/v1/token?grant_type=pkce', {
    method:'POST', body:{ auth_code:code, code_verifier:pending.verifier },
  });
  localStorage.removeItem(verifierKey);
  saveSession(data);
}

async function requestLearning(action, body = {}) {
  if (!session) throw Error('Sign in to open your purchases.');
  if (session.expires_at < Date.now() + 30000) {
    try {
      saveSession(await WWS.request('/auth/v1/token?grant_type=refresh_token', {
        method:'POST', body:{ refresh_token:session.refresh_token },
      }));
    } catch {
      resetSession();
      throw Error('Your session expired. Request a new sign-in link.');
    }
  }
  const result = await fetch('/api/commerce?action=' + action, {
    method:'POST', cache:'no-store',
    headers:{ 'Content-Type':'application/json', Authorization:'Bearer ' + session.access_token },
    body:JSON.stringify(body),
  });
  const data = await result.json();
  if (result.status === 401) resetSession();
  if (!result.ok) throw Error(data.error || 'The Learning Studio is temporarily unavailable.');
  return data;
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

async function showFiles(loadId) {
  const note = $('#file-status');
  const grid = $('#student-files');
  grid.replaceChildren();
  note.textContent = 'Finding your documents…';
  const {files} = await requestLearning('documents');
  if (loadId !== viewId) return;
  note.textContent = files.some(file => !file.unavailable) ? 'Select a document for a fresh download link.' :
    files.length ? 'Contact support if you have questions about access.' : 'No documents found. If you bought a file, check that you signed in with your checkout email or contact support below.';
  for (const file of files) {
    const card = element('article', '', 'student-course');
    const button = element('button', 'Download', 'btn dark');
    button.type = 'button';
    if (file.unavailable) {
      card.append(element('h3',file.title), element('p',new Date(file.paid).toLocaleDateString()), element('strong',file.unavailable));
      grid.append(card);
      continue;
    }
    button.setAttribute('aria-label', 'Download ' + file.title);
    const help = element('span', '');
    help.setAttribute('role','status');
    button.onclick = async () => {
      button.disabled = true;
      help.textContent = 'Preparing download…';
      try {
        const {url} = await requestLearning('documents', {order:file.order, item:file.id});
        if (loadId !== viewId) return;
        help.textContent = '';
        location.assign(url);
      } catch (error) {
        if (loadId === viewId) help.textContent = error.message;
        else if (!session) status(error.message);
      } finally {
        button.disabled = false;
      }
    };
    card.append(element('h3',file.title), element('p',new Date(file.paid).toLocaleDateString() + ' | ' + file.filename), button, help);
    grid.append(card);
  }
}

async function showLibrary() {
  const loadId = ++viewId;
  const grid = $('#student-courses');
  grid.replaceChildren();
  view('library');
  status();
  await showFiles(loadId).catch(error => {
    if (loadId === viewId) $('#file-status').textContent = error.message;
    else if (!session) status(error.message);
  });
  if (loadId !== viewId) return;
  const data = await requestLearning('library');
  if (loadId !== viewId) return;
  if (!data.courses.length) {
    const card = element('article', '', 'student-course');
    const link = element('a', 'Browse courses', 'btn dark');
    link.href = '/#courses';
    card.append(element('h2','No courses yet'), element('p','If you already enrolled, sign in with the email you used at checkout.'), link);
    grid.append(card);
  }
  for (const course of data.courses) {
    const card = element('article', '', 'student-course');
    if (course.unavailable) {
      card.append(element('h2',course.title), element('p','Access unavailable. Check your payment or contact support.'));
      grid.append(card);
      continue;
    }
    const button = element('button', 'Open course', 'btn dark');
    button.type = 'button';
    button.onclick = () => openCourse(course).catch(error => status(error.message));
    card.append(element('h2',course.title), element('p',course.description), button);
    grid.append(card);
  }
  view('library');
  status();
}

async function openCourse(course) {
  const loadId = ++viewId;
  status('Loading your lessons…');
  const data = await requestLearning('course', {course:course.id});
  if (loadId !== viewId) return;
  if (!data.lessons.length) throw Error('Lessons are temporarily unavailable. Contact support for help.');
  currentCourse = course;
  lessons = data.lessons;
  completed = new Set(data.completed);
  $('#course-title').textContent = course.title;
  view('player');
  const next = lessons.findIndex(lesson => !completed.has(lesson.id));
  showLesson(next === -1 ? 0 : next);
  $(matchMedia('(max-width:700px)').matches ? '#lesson-title' : '#course-title').focus();
  status();
}

function showLesson(index) {
  selection = index;
  const lesson = lessons[index];
  const count = lessons.filter(item => completed.has(item.id)).length;
  $('#progress-label').textContent = count + ' of ' + lessons.length + ' lessons complete';
  $('#progress-meter').max = lessons.length;
  $('#progress-meter').value = count;
  $('#lesson-list').replaceChildren(...lessons.map((item, position) => {
    const li = document.createElement('li');
    const label = (completed.has(item.id) ? '✓ ' : '') + item.position + '. ' + item.title;
    const button = element('button',label);
    button.type = 'button';
    if (position === index) button.setAttribute('aria-current','step');
    button.onclick = () => { showLesson(position); $('#lesson-title').focus(); };
    li.append(button);
    return li;
  }));
  $('#lesson-position').textContent = 'MODULE ' + lesson.position;
  $('#lesson-title').textContent = lesson.title;
  $('#lesson-body').replaceChildren(...lesson.body.split(/\n\s*\n/).map(paragraph => element('p',paragraph)));
  $('#worksheet-note').hidden = $('#save-worksheet').hidden = !lesson.worksheet;
  const format = lesson.file?.endsWith('.xlsx') ? 'Excel' : lesson.file ? 'fillable PDF' : 'text';
  $('#save-worksheet').textContent = 'Download worksheet (' + format + ')';
  $('#worksheet-note').textContent = (format === 'Excel'
    ? 'Open the workbook in Excel and enter your figures in the lime cells.'
    : lesson.file ? 'Open the PDF in a reader that supports fillable forms.' : 'Open the worksheet in a text editor.')
    + ' Save a copy on your device. Course progress does not save your answers.';
  const button = $('#complete-lesson');
  button.disabled = completed.has(lesson.id);
  button.textContent = button.disabled ? 'Lesson complete' : 'Mark complete & continue';
}

$('#student-sign-in').onsubmit = async event => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button');
  button.disabled = true;
  status('Sending your sign-in link…');
  try {
    await requestLink($('#student-email').value.trim());
    status('Check your inbox for the sign-in link. Open the newest link in this browser within 15 minutes.');
  } catch (error) {
    status(error.status === 429 ? 'Too many sign-in requests. Wait before trying again.' : 'Could not send a sign-in link. Please try again or contact support.');
  } finally { button.disabled = false; }
};

$('#sign-out').onclick = async () => {
  const token = session?.access_token;
  resetSession();
  status('You’re signed out.');
  if (token) {
    try { await WWS.request('/auth/v1/logout?scope=local', {method:'POST',token}); } catch {}
  }
};

$('#back-to-courses').onclick = () => showLibrary().catch(error => status(error.message));
$('#save-worksheet').onclick = async event => {
  const lesson = lessons[selection];
  if (!lesson?.worksheet) return;
  if (lesson.file) {
    const button = event.currentTarget;
    button.disabled = true;
    status();
    try {
      const {url} = await requestLearning('worksheet', {course:currentCourse.id, lesson:lesson.id});
      const target = new URL(url);
      if (target.origin !== new URL(window.WWS_BACKEND.url).origin ||
          !target.pathname.startsWith('/storage/v1/object/sign/wws-private/')) {
        throw Error('Invalid worksheet link.');
      }
      if (lessons[selection] === lesson && session) window.location.assign(url);
    } catch (error) {
      status(error.message);
    } finally {
      button.disabled = false;
    }
    return;
  }
  const url = URL.createObjectURL(new Blob([lesson.worksheet.startsWith('From Idea to Launch | Module ') ? lesson.worksheet : lesson.title + '\n\n' + lesson.worksheet], {type:'text/plain;charset=utf-8'}));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'why-wait-start-module-' + lesson.position + '-worksheet.txt';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

$('#complete-lesson').onclick = async event => {
  const button = event.currentTarget;
  const lesson = lessons[selection];
  const course = currentCourse;
  const loadId = viewId;
  button.disabled = true;
  try {
    await requestLearning('progress',{course:course.id, lesson:lesson.id});
    if (viewId !== loadId) return;
    completed.add(lesson.id);
    const next = lessons.findIndex(item => !completed.has(item.id));
    showLesson(next < 0 ? selection : next);
    status(next < 0 ? 'You completed the course.' : 'Progress saved.');
    $('#lesson-title').focus();
  } catch (error) {
    button.disabled = false;
    status(error.message);
  }
};

(async () => {
  session = readStorage(sessionStorage, sessionKey);
  try {
    await finishSignIn();
    if (session) await showLibrary();
    else { view('signin'); status(); }
  } catch (error) {
    view(session ? 'library' : 'signin');
    status(error.message);
  }
})();
