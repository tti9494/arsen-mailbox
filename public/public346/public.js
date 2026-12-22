import destinations from './social.js';

const script = document.querySelector('script[data-screen]');
const screen = script.dataset.screen;
const options = {
  setup: ['.guide-header', '.site-logo', 'nav, #theme'],
  home: ['.site-nav', '.brand', '.nav-links'],
  community: ['.community-header', '.brand-lockup', '.community-nav, #community-theme'],
  'ai-assistants': ['.guide-header', '.site-logo', 'nav, #theme'],
  'apply-join': [null, null, null],
  'apply-yoonbot': ['.hero .nav', '.nav > div', '.nav-links'],
  invites: ['.site-header', '.brand', '.site-nav']
};
const [oldSelector, brandSelector, navSelector] = options[screen];
const old = oldSelector && document.querySelector(oldSelector);
const bar = document.createElement('header');
bar.className = 'public-bar';
const inner = document.createElement('div');
inner.className = 'public-bar-inner';
const brand = old?.querySelector(brandSelector) ?? document.createElement('a');
if (!brand.textContent) {
  brand.href = 'https://arsen-ai.com/';
  brand.textContent = 'ARSEN AI';
}
brand.classList.add('public-brand');
const oldNav = old ? [...old.querySelectorAll(navSelector)] : [];
if (screen !== 'community') {
  const legacy = old?.querySelector('#theme, [data-theme-toggle]');
  if (legacy) {
    const index = oldNav.indexOf(legacy);
    if (index >= 0) oldNav.splice(index, 1);
    legacy.remove();
  }
  const key = screen === 'invites' ? 'pickle.display.theme' :
    ['home', 'ai-assistants', 'setup'].includes(screen) ? 'arsen-assistant-theme' : 'arsen-public-theme';
  const media = matchMedia('(prefers-color-scheme: dark)');
  const choice = document.createElement('select');
  choice.className = 'public-theme';
  choice.setAttribute('aria-label', '화면 테마');
  for (const [value, label] of [['system', '기기 설정'], ['light', '밝게'], ['dark', '어둡게']]) {
    choice.add(new Option(label, value));
  }
  function restore() {
    let stored;
    try { stored = localStorage.getItem(key); } catch {}
    choice.value = ['light', 'dark'].includes(stored) ? stored : 'system';
    apply();
  }
  function apply() {
    const theme = choice.value === 'system' ? (media.matches ? 'dark' : 'light') : choice.value;
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
    if (screen === 'apply-join') document.body.classList.toggle('dark-mode', theme === 'dark');
  }
  restore();
  choice.addEventListener('change', () => {
    apply();
    try { localStorage.setItem(key, choice.value); } catch {}
  });
  media.addEventListener('change', apply);
  window.addEventListener('storage', e => { if (e.key === key || e.key === null) restore(); });
  oldNav.push(choice);
}
const links = document.createElement('div');
links.className = 'public-nav';
links.append(...oldNav);
const feedback = document.createElement('a');
feedback.className = 'public-feedback';
const feedbackPath = new URL('/feedback', screen === 'community' ? location.origin : 'https://mailbox.arsen-ai.com');
feedbackPath.searchParams.set('from', screen);
feedback.href = feedbackPath;
feedback.referrerPolicy = 'no-referrer';
feedback.textContent = '버그·의견';
const oldFeedback = old?.querySelector('a[href="/feedback"]');
if (oldFeedback) feedback.setAttribute('aria-label', oldFeedback.textContent);
document.querySelectorAll('a[href="/feedback"]').forEach(a => { a.href = feedbackPath; });
const button = (text, cls) => {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = cls;
  b.textContent = text;
  return b;
};
const menu = button('메뉴', 'public-menu');
const join = button('함께하기', 'public-join');
const close = button('닫기', 'public-close');
const dialog = document.createElement('dialog');
dialog.className = 'public-drawer';
dialog.id = 'public-menu-dialog';
dialog.setAttribute('aria-labelledby', 'public-menu-title');
const heading = document.createElement('h2');
heading.id = 'public-menu-title';
heading.textContent = '소식·함께하기';
const group = document.createElement('nav');
group.className = 'public-social';
group.setAttribute('aria-label', heading.textContent);
const label = document.createElement('strong');
label.textContent = heading.textContent;
group.append(label);
for (const [name, address, symbol] of destinations) {
  const a = document.createElement('a');
  const url = new URL(address);
  url.searchParams.set('from', screen);
  Object.assign(a, {href: url.href, target: '_blank', rel: 'noopener noreferrer', referrerPolicy: 'no-referrer'});
  a.setAttribute('aria-label', name + ' (새 창)');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS(svg.namespaceURI, 'use');
  svg.setAttribute('aria-hidden', 'true');
  use.setAttribute('href', '/public346/social.svg#' + symbol);
  svg.append(use);
  a.append(svg, name);
  group.append(a);
}
const drawerNav = document.createElement('div');
drawerNav.className = 'drawer-nav';
dialog.append(heading, close, group.cloneNode(true), drawerNav);
inner.append(brand, links, feedback, menu);
bar.append(inner);
const insert = screen === 'apply-yoonbot' ? old.closest('header') : old;
(insert ?? document.body.firstElementChild).before(bar);
old?.remove();
bar.after(group);
document.body.append(dialog, join);
document.body.classList.add('design-public', 'surface-' + screen);
document.documentElement.dataset.proposal = 'final';
const phone = matchMedia('(max-width:860px)');
let opener;
function arrange() {
  if (!phone.matches && dialog.open) dialog.close();
  (phone.matches ? drawerNav : links).append(...oldNav);
}
arrange();
phone.addEventListener('change', arrange);
for (const trigger of [menu, join]) {
  trigger.setAttribute('aria-controls', dialog.id);
  trigger.setAttribute('aria-haspopup', 'dialog');
  trigger.addEventListener('click', () => { opener = trigger; dialog.showModal(); close.focus(); });
}
close.addEventListener('click', () => dialog.close());
dialog.addEventListener('close', () => opener?.focus());
drawerNav.addEventListener('click', event => { if (event.target.closest('a')) dialog.close(); });
// Keep the description and the surrounding actions available when a hero image cannot load.
for (const img of document.querySelectorAll('.revised-sample img, .community-hero-art img')) {
  const showDescription = () => {
    const figure = img.closest('figure');
    if (figure.querySelector('.image-description')) return;
    const description = document.createElement('p');
    description.className = 'image-description';
    description.textContent = img.alt;
    img.hidden = true;
    figure.prepend(description);
  };
  img.addEventListener('error', showDescription, {once:true});
  if (img.complete && !img.naturalWidth && img.currentSrc) showDescription();
}
