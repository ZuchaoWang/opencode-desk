/* OpenCode Desk — design prototype behaviour
   A single-page prototype over seeded data. No network, no build step:
   open index.html, or serve the folder over HTTP. */

(() => {
  'use strict';

  // --- state ---

  const PROJECTS_KEY = 'desk.projects.v3';
  const LANG_KEY = 'desk.lang.v2';
  const MAX_SIDEBAR_CHATS = 5;
  const SAMPLE_PROJECT_ID = 'diabetes';
  const SAMPLE_CHAT_ID = 'presentation';

  const DEFAULT_PROJECTS = [
    {
      id: 'default',
      name: 'Default',
      permanent: true,
      expanded: true,
      chats: [{ id: 'general', title: 'General questions', messages: [], pending: [] }],
    },
    {
      id: SAMPLE_PROJECT_ID,
      name: 'Diabetes research',
      expanded: true,
      chats: [
        { id: SAMPLE_CHAT_ID, title: 'Prepare presentation', sample: true, messages: [], pending: [] },
        { id: 'trials', title: 'Clinical trial analysis', messages: [], pending: [] },
        { id: 'literature', title: 'Literature review', messages: [], pending: [] },
        { id: 'guidelines', title: 'Compare treatment guidelines', messages: [], pending: [] },
        { id: 'evidence', title: 'Summarize evidence', messages: [], pending: [] },
        { id: 'references', title: 'Review references', messages: [], pending: [] },
        { id: 'outline', title: 'Draft research outline', messages: [], pending: [] },
        { id: 'questions', title: 'Initial research questions', messages: [], pending: [] },
      ],
    },
    {
      id: 'statistics',
      name: 'Statistical analysis',
      expanded: false,
      chats: [
        { id: 'clean', title: 'Clean dataset', messages: [], pending: [] },
        { id: 'regression', title: 'Regression analysis', messages: [], pending: [] },
        { id: 'results', title: 'Review results', messages: [], pending: [] },
      ],
    },
    {
      id: 'grant',
      name: 'Grant proposal',
      expanded: false,
      chats: [
        { id: 'draft', title: 'Draft proposal', messages: [], pending: [] },
        { id: 'budget', title: 'Review budget', messages: [], pending: [] },
      ],
    },
  ];

  const ZH = {
    'Projects': '项目',
    'New project': '新建项目',
    'New chat': '新建对话',
    'Settings': '设置',
    'Project': '项目',
    'Project overview': '项目概览',
    'Conversations': '对话',
    'conversations': '个对话',
    'Preview': '预览',
    'Working': '正在工作',
    'Today, 10:24 AM': '今天 10:24',
    '12 slides': '12 张幻灯片',
    'Daily': '每日',
    'Toggle navigation': '切换导航',
    'Message': '消息',
    'Send message': '发送消息',
    'Stop': '停止',
    'Pending': '待发送',
    'Back to files': '返回文件',
    'Close workspace': '关闭工作区',
    'Conversation views': '对话视图',
    'Previous slide': '上一页',
    'Next slide': '下一页',
    'Search conversations': '搜索对话',
    'Stopped': '已停止',
    'Message sent': '消息已发送',
    'Sent — applied at the next step': '已发送，将在下一步生效',
    'Execution stopped — demo': '执行已停止（演示）',
    'Conversation options — prototype': '对话选项（原型）',
    'Checking slide layout': '正在检查幻灯片版式',
    'Collapse project': '收起项目',
    'Expand project': '展开项目',
    'Search conversations…': '搜索对话…',
    'No conversations yet.': '暂无对话。',
    'No matching conversations.': '未找到匹配的对话。',
    'Permanent project': '永久项目',
    'Local Git': '本地 Git',
    'Cancel': '取消',
    'Create project': '创建项目',
    'Create a project in your personal workspace.': '在个人工作区中创建项目。',
    'Project name': '项目名称',
    'Enter project name…': '输入项目名称…',
    'A local Git repository will be initialized automatically.': '将自动初始化本地 Git 仓库。',
    'Enter a simple project name without path separators.': '请输入不含路径分隔符的项目名称。',
    'A project with this name already exists.': '已有同名项目。',
    'Interface preferences': '界面偏好',
    'Language': '语言',
    'Choose the interface language.': '选择界面语言。',
    'Changes apply immediately.': '更改立即生效。',
    'Session': '登录会话',
    'Log out': '退出登录',
    'Log in': '登录',
    'Username': '用户名',
    'Password': '密码',
    'Prototype only — no authentication.': '仅为原型，不进行身份验证。',
    'Select or create a project to continue': '选择或创建项目以继续',
    'Choose a project from the sidebar to start working.': '从侧边栏选择项目开始工作。',
    'How can I help?': '有什么可以帮您？',
    'Start a conversation about your research or investigation.': '开始研究或调查相关的对话。',
    'Conversation': '对话',
    'New conversation': '新建对话',
    'Show more': '查看更多',
    'Connected': '已连接',
    'Workspace': '工作区',
    'Files': '文件',
    'Status': '状态',
    'Chat': '对话',
    'Upload': '上传',
    'Copy path': '复制路径',
    'Download': '下载',
    'File preview': '文件预览',
    'Local version history is saved automatically.': '本地版本历史会自动保存。',
    'Primary agent': '主代理',
    'Subagents · 2': '子代理 · 2',
    'Subagent': '子代理',
    'Scheduled tasks · 1': '定时任务 · 1',
    'Pending messages': '待处理消息',
    'No pending messages': '暂无待处理消息',
    'Running': '运行中',
    'Completed': '已完成',
    'Idle': '空闲',
    'Active': '启用',
    'Message OpenCode…': '向 OpenCode 发送消息…',
    'Text only · Upload files in workspace': '仅文本 · 请在工作区上传文件',
    'OpenCode can make mistakes. Review important results.': 'OpenCode 可能出错，请核查重要结果。',
    'No files in this project yet.': '此项目暂无文件。',
  };

  let projects = loadProjects();
  let lang = localStorage.getItem(LANG_KEY) === 'zh' ? 'zh' : 'en';
  let view = { kind: 'home', project: null, chat: null };
  let currentPath = 'output/diabetes_review.pptx';
  let lastRouteKey = null;

  // --- short helpers ---

  const $ = (selector) => document.querySelector(selector);
  const $$ = (selector) => [...document.querySelectorAll(selector)];
  const t = (key) => (lang === 'zh' ? ZH[key] ?? key : key);
  const uniqueId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const projectPath = (project) => `/projects/${project.id}`;
  const chatPath = (project, chat) => `${projectPath(project)}/chats/${chat.id}`;
  const filesPath = (project, chat) => `${chatPath(project, chat)}/files`;
  const statusPath = (project, chat) => `${chatPath(project, chat)}/status`;
  const previewPath = (project, chat, path) =>
    `${filesPath(project, chat)}/${path.split('/').map(encodeURIComponent).join('/')}`;
  const findProject = (id) => projects.find((project) => project.id === id) ?? null;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function template(id) {
    return document.getElementById(id).content.cloneNode(true);
  }

  // --- persistence ---

  function loadProjects() {
    try {
      const stored = JSON.parse(localStorage.getItem(PROJECTS_KEY));
      return Array.isArray(stored) && stored.length ? stored : structuredClone(DEFAULT_PROJECTS);
    } catch {
      return structuredClone(DEFAULT_PROJECTS);
    }
  }

  function saveProjects() {
    try {
      localStorage.setItem(PROJECTS_KEY, JSON.stringify(projects));
    } catch {
      /* prototype: ignore quota errors */
    }
  }

  // --- i18n ---

  function applyLanguage(root = document) {
    root.querySelectorAll('[data-i18n]').forEach((node) => {
      node.textContent = t(node.dataset.i18n);
    });
    root.querySelectorAll('[data-i18n-placeholder]').forEach((node) => {
      node.placeholder = t(node.dataset.i18nPlaceholder);
    });
    root.querySelectorAll('[data-i18n-title]').forEach((node) => {
      node.title = t(node.dataset.i18nTitle);
    });
    root.querySelectorAll('[data-i18n-aria]').forEach((node) => {
      node.setAttribute('aria-label', t(node.dataset.i18nAria));
    });
    document.documentElement.lang = lang;
    document.title = lang === 'zh' ? 'OpenCode Desk — 设计原型' : 'OpenCode Desk — Design prototype';
  }

  // --- toast ---

  let toastTimer;
  function toast(message) {
    document.querySelector('.toast')?.remove();
    const node = el('div', 'toast', message);
    document.body.append(node);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.remove(), 2300);
  }

  // --- routing ---

  function go(path) {
    if (location.hash === `#${path}`) render();
    else location.hash = path;
  }

  function parseRoute() {
    const parts = (location.hash.replace(/^#/, '') || '/').split('/').filter(Boolean);

    if (parts.length === 0) return { kind: 'home' };
    if (parts[0] === 'login') return { kind: 'login' };
    if (parts[0] === 'settings') return { kind: 'settings' };
    if (parts[0] === 'new-project') return { kind: 'new-project' };
    if (parts[0] === 'home') return { kind: 'home' };

    if (parts[0] === 'projects') {
      const project = findProject(parts[1]);
      if (!project) return null;
      if (parts[2] === 'new-chat' && parts.length === 3) return { kind: 'draft', project };
      if (parts[2] === 'chats') {
        const chat = project.chats.find((item) => item.id === parts[3]);
        if (chat) {
          if (parts.length === 4) return { kind: 'chat', project, chat };
          if (parts[3 + 1] === 'files') {
            if (parts.length === 5) return { kind: 'files', project, chat };
            const path = parts.slice(5).map((part) => {
              try {
                return decodeURIComponent(part);
              } catch {
                return part;
              }
            }).join('/');
            if (path) return { kind: 'preview', project, chat, path };
          }
          if (parts[4] === 'status' && parts.length === 5) return { kind: 'status', project, chat };
        }
      }
      if (parts.length === 2) return { kind: 'project', project };
    }

    return null;
  }

  // --- sidebar ---

  function renderSidebar() {
    const root = $('#sidebarProjects');
    root.replaceChildren();

    for (const project of projects) {
      const row = el('div', 'project');
      if (view.project === project && view.kind === 'project') row.classList.add('active');

      const toggle = el('button', 'project-toggle', project.expanded ? '⌄' : '›');
      toggle.type = 'button';
      toggle.setAttribute('aria-expanded', String(Boolean(project.expanded)));
      toggle.setAttribute('aria-label', t(project.expanded ? 'Collapse project' : 'Expand project'));
      toggle.addEventListener('click', () => {
        project.expanded = !project.expanded;
        saveProjects();
        renderSidebar();
      });

      const title = el('button', 'project-title', project.name);
      title.type = 'button';
      title.addEventListener('click', () => go(projectPath(project)));

      const count = el('span', 'count', project.permanent ? '♙' : String(project.chats.length));
      row.append(toggle, title, count);
      root.append(row);

      if (!project.expanded) continue;

      for (const chat of project.chats.slice(0, MAX_SIDEBAR_CHATS)) {
        const link = el('button', 'chatlink', chat.title);
        link.type = 'button';
        if (view.chat === chat) link.classList.add('active');
        link.addEventListener('click', () => go(chatPath(project, chat)));
        root.append(link);
      }

      if (project.chats.length > MAX_SIDEBAR_CHATS) {
        const more = el(
          'button',
          'more',
          `${t('Show more')} · ${project.chats.length - MAX_SIDEBAR_CHATS}`,
        );
        more.type = 'button';
        more.addEventListener('click', () => go(projectPath(project)));
        root.append(more);
      }
    }

    $('#settingsNav').classList.toggle('active', view.kind === 'settings');
    applyLanguage(root);
  }

  // --- header, thread, composer ---

  function renderHeader() {
    const crumb = $('#crumb');
    const heading = $('#heading');

    if (view.kind === 'chat') {
      crumb.textContent = `${view.project.name} / ${t('Conversation')}`;
      heading.textContent = view.chat.title;
    } else if (view.kind === 'draft') {
      crumb.textContent = `${view.project.name} / ${t('Conversation')}`;
      heading.textContent = t('New conversation');
    } else if (view.kind === 'files' || view.kind === 'status' || view.kind === 'preview') {
      crumb.textContent = `${view.project.name} / ${view.chat.title}`;
      heading.textContent = view.kind === 'files'
        ? t('Files')
        : view.kind === 'status'
          ? t('Status')
          : view.path.split('/').pop() ?? t('Preview');
    } else {
      crumb.textContent = '';
      heading.textContent = 'OpenCode Desk';
    }
  }

  function userBubble(text) {
    return el('div', 'user', text);
  }

  function renderThread() {
    const thread = $('#thread');
    thread.replaceChildren();

    if (!inConversation() && view.kind !== 'draft') {
      updateComposerState();
      return;
    }

    if (view.kind === 'draft') {
      thread.append(template('tpl-draft'));
      applyLanguage(thread);
      updateComposerState();
      return;
    }

    if (view.chat.sample) {
      thread.append(template('tpl-thread-sample'));
      const sample = thread;
      sample.querySelector('[data-runtime]').textContent = view.chat.stopped
        ? t('Stopped')
        : `${t('Running')} · 8s`;
      sample.querySelector('[data-working]').textContent = view.chat.stopped
        ? t('Stopped')
        : `◌  ${t('Working')} · 1m 24s`;
    }

    for (const message of view.chat.messages) thread.append(userBubble(message));

    if (!thread.childElementCount) thread.append(template('tpl-draft'));
    applyLanguage(thread);
    updateComposerState();

    const scroll = $('#scroll');
    scroll.scrollTop = scroll.scrollHeight;
  }

  function inConversation() {
    return ['chat', 'files', 'status', 'preview'].includes(view.kind);
  }

  function isRunning() {
    return inConversation() && view.chat.sample && !view.chat.stopped;
  }

  function updateComposerState() {
    $('#stopBtn').classList.toggle('hidden', !isRunning());
    $('#sendBtn').disabled = !$('#msg').value.trim();
  }

  // --- workspace panel ---

  function renderFiles() {
    const files = $('#files');
    files.replaceChildren();

    if (view.project && view.project.id === SAMPLE_PROJECT_ID) {
      files.append(template('tpl-files-sample'));
      applyLanguage(files);
      slide = 1;
      const label = files.querySelector('[data-slide]');
      if (label) label.textContent = slideLabel();
      if (view.kind === 'preview') {
        openFile(view.path);
      } else {
        currentPath = files.querySelector('.filerow.selected')?.dataset.path ?? 'output/diabetes_review.pptx';
      }
      return;
    }

    currentPath = '';

    const project = view.project;
    const header = el('div', 'foldertitle');
    header.append(el('span', null, `▱  ${project ? project.name : t('Workspace')}`));
    const upload = el('button', 'upload', `↑ ${t('Upload')}`);
    upload.type = 'button';
    upload.dataset.action = 'upload';
    header.append(upload);
    files.append(header, el('p', 'muted', t('No files in this project yet.')));
  }

  function pendingRow(pending) {
    const row = el('div', 'statusitem');
    row.append(el('span', 'spin', '◌'));
    const body = el('div');
    body.append(el('strong', null, pending.text.length > 60 ? `${pending.text.slice(0, 60)}…` : pending.text));
    body.append(el('div', 'muted', t('Pending')));
    row.append(body);
    return row;
  }

  function renderStatus() {
    const status = $('#status');
    status.replaceChildren();

    const chat = view.chat;
    const sample = Boolean(chat?.sample);
    status.append(template(sample ? 'tpl-status-sample' : 'tpl-status-idle'));
    applyLanguage(status);

    if (sample && chat.stopped) {
      const state = status.querySelector('[data-agent-state]');
      state.textContent = t('Stopped');
      state.dataset.i18n = 'Stopped';
      status.querySelector('[data-agent-time]').textContent = '';
    }

    const list = status.querySelector('[data-pending-list]');
    const empty = status.querySelector('[data-pending-empty]');
    const pending = chat?.pending ?? [];
    empty.classList.toggle('hidden', pending.length > 0);

    if (chat) {
      for (const item of pending) list.append(pendingRow(item));
    }
  }

  function setPanel(name) {
    for (const panel of ['files', 'status']) {
      $(`#${panel}`).classList.toggle('hidden', panel !== name);
    }
    $('#tabFiles').classList.toggle('selected', name === 'files');
    $('#tabStatus').classList.toggle('selected', name === 'status');
    $('#tabFiles').setAttribute('aria-selected', String(name === 'files'));
    $('#tabStatus').setAttribute('aria-selected', String(name === 'status'));
  }

  function renderWorkspace() {
    renderFiles();
    renderStatus();
    setPanel(view.kind === 'status' ? 'status' : 'files');
    $('#workspace').classList.toggle('hidden', view.kind === 'home' || view.kind === 'login');
    $('#workspace').classList.toggle('preview-mode', view.kind === 'preview');
  }

  function setMobileView(name) {
    $('#app').classList.add('show-right');
    setPanel(name);
    $('#navChat').classList.remove('on');
    $('#navFiles').classList.toggle('on', name === 'files');
    $('#navStatus').classList.toggle('on', name === 'status');
  }

  function showChat() {
    if (inConversation()) {
      go(chatPath(view.project, view.chat));
    } else if (view.kind === 'draft') {
      $('#app').classList.remove('show-right');
      $('#navChat').classList.add('on');
      $('#navFiles').classList.remove('on');
      $('#navStatus').classList.remove('on');
    }
  }

  function showFiles() {
    if (inConversation()) {
      go(filesPath(view.project, view.chat));
    } else if (view.kind === 'draft') {
      renderFiles();
      setMobileView('files');
    }
  }

  function showStatus() {
    if (inConversation()) {
      go(statusPath(view.project, view.chat));
    } else if (view.kind === 'draft') {
      renderStatus();
      setMobileView('status');
    }
  }

  function setSidebar(open) {
    const sidebar = $('#sidebar');
    const wasOpen = sidebar.classList.contains('open');

    sidebar.classList.toggle('open', open);
    $('#scrim').hidden = !open;

    for (const selector of ['.main', '.right', '.route-page', '.mobilebar']) {
      const node = $(selector);
      if (node) node.inert = open;
    }

    if (open && !wasOpen) {
      sidebar.querySelector('a, button')?.focus();
    } else if (!open && wasOpen && sidebar.contains(document.activeElement)) {
      [...document.querySelectorAll('[data-action="toggle-sidebar"]')]
        .find((node) => node.offsetParent)
        ?.focus();
    }
  }

  // --- pages ---

  function renderPage() {
    const page = $('#routePage');
    page.replaceChildren();

    if (view.kind === 'home') {
      page.append(template('tpl-home'));
    } else if (view.kind === 'new-project') {
      page.append(template('tpl-new-project'));
      wireNewProject(page);
    } else if (view.kind === 'settings') {
      page.append(template('tpl-settings'));
      wireSettings(page);
    } else if (view.kind === 'login') {
      page.append(template('tpl-login'));
      wireLogin(page);
    } else if (view.kind === 'project') {
      page.append(template('tpl-project'));
      renderProjectPage(page);
    }

    applyLanguage(page);
  }

  function renderProjectPage(page) {
    const project = view.project;
    page.querySelector('[data-project-name]').textContent = project.name;
    page.querySelector('[data-project-count]').textContent = `${project.chats.length} ${t('conversations')}`;
    page.querySelector('[data-project-summary]').textContent = `▱ ${t('Workspace')} · ${
      project.permanent ? t('Permanent project') : t('Local Git')
    }`;

    const newChat = page.querySelector('[data-action="new-chat"]');
    newChat.addEventListener('click', () => go(`${projectPath(project)}/new-chat`));

    const list = page.querySelector('[data-conversation-list]');
    const search = page.querySelector('[data-conversation-search]');

    const draw = (query = '') => {
      list.replaceChildren();
      const matches = project.chats.filter((chat) =>
        chat.title.toLowerCase().includes(query.trim().toLowerCase()),
      );

      if (!matches.length) {
        list.append(el('div', 'project-empty', t(project.chats.length ? 'No matching conversations.' : 'No conversations yet.')));
        return;
      }

      for (const chat of matches) {
        const row = el('button', 'conversation-row');
        row.type = 'button';
        row.append(el('span', 'chevron', '◉'));
        const body = el('div');
        body.append(el('strong', null, chat.title));
        body.append(el('span', 'muted', chat.sample && !chat.stopped ? t('Running') : t('Conversation')));
        row.append(body, el('span', 'arrow', '›'));
        row.addEventListener('click', () => go(chatPath(project, chat)));
        list.append(row);
      }
    };

    search.addEventListener('input', () => draw(search.value));
    draw();
  }

  function wireNewProject(page) {
    const form = page.querySelector('#newProjectForm');
    const input = page.querySelector('#projectName');
    const error = page.querySelector('#projectError');
    const submit = page.querySelector('#createProject');

    const validate = () => {
      const name = input.value.trim();
      let message = '';
      if (name && (/[\\/]/.test(name) || name.startsWith('.') || /[\x00-\x1f]/.test(name))) {
        message = t('Enter a simple project name without path separators.');
      } else if (projects.some((project) => project.name.toLowerCase() === name.toLowerCase())) {
        message = t('A project with this name already exists.');
      }
      error.textContent = message;
      submit.disabled = !name || Boolean(message);
    };

    input.addEventListener('input', validate);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      validate();
      if (submit.disabled) return;
      const project = {
        id: uniqueId(),
        name: input.value.trim(),
        expanded: true,
        chats: [],
      };
      projects.push(project);
      saveProjects();
      go(projectPath(project));
    });

    validate();
    input.focus();
  }

  function wireSettings(page) {
    const select = page.querySelector('#languageSelect');
    select.value = lang;
    select.addEventListener('change', () => {
      lang = select.value === 'zh' ? 'zh' : 'en';
      localStorage.setItem(LANG_KEY, lang);
      render();
    });
  }

  function wireLogin(page) {
    page.querySelector('#loginForm').addEventListener('submit', (event) => {
      event.preventDefault();
      go('/');
    });
  }

  // --- composition ---

  function currentDraftText() {
    return $('#msg').value.trim();
  }

  function clearDraft() {
    $('#msg').value = '';
    updateComposerState();
  }

  function sendMessage() {
    const text = currentDraftText();
    if (!text) return;

    if (view.kind === 'draft') {
      const chat = { id: uniqueId(), title: text.slice(0, 48), messages: [text], pending: [] };
      view.project.chats.unshift(chat);
      view.project.expanded = true;
      saveProjects();
      clearDraft();
      go(chatPath(view.project, chat));
      return;
    }

    if (!inConversation()) return;

    view.chat.messages.push(text);
    saveProjects();
    clearDraft();
    renderThread();
    renderStatus();
    toast(isRunning() ? t('Sent — applied at the next step') : t('Message sent'));
  }

  function stopRun() {
    if (!inConversation()) return;
    view.chat.stopped = true;
    saveProjects();
    renderThread();
    renderStatus();
    toast(t('Execution stopped — demo'));
  }

  // --- delegated actions ---

  const actions = {
    home: () => go('/'),
    'new-project': () => go('/new-project'),
    settings: () => go('/settings'),
    logout: () => go('/login'),
    'new-chat': () => view.project && go(`${projectPath(view.project)}/new-chat`),
    'toggle-sidebar': () => setSidebar(!$('#sidebar').classList.contains('open')),
    'close-sidebar': () => setSidebar(false),
    'show-chat': showChat,
    'panel-files': showFiles,
    'panel-status': showStatus,
    stop: stopRun,
    upload: () => $('#upload')?.click(),
    download: () => toast(`${t('Download')} — ${currentPath.split('/').pop()}`),
    'preview-file': (node) => openSelected(node.dataset.path ?? currentPath),
    'open-file': (node) => openSelected(node.dataset.path),
    'toggle-folder': (node) => toggleFolder(node.dataset.folder, node),
    'slide-prev': () => moveSlide(-1),
    'slide-next': () => moveSlide(1),
    'copy-path': () => copyPath(currentPath),
  };

  function openSelected(path) {
    if (view.kind === 'draft') {
      setMobileView('files');
      openFile(path);
      return;
    }
    go(previewPath(view.project, view.chat, path));
  }

  function openFile(path) {
    if (!path) return;
    currentPath = path;

    const panel = $('#files');
    panel.querySelectorAll('.filerow').forEach((row) => {
      row.classList.toggle('selected', row.dataset.path === path);
    });

    const label = panel.querySelector('[data-preview-name]');
    if (label) label.textContent = path.split('/').pop();

    const deck = /\.pptx?$/i.test(path);
    panel.querySelector('[data-preview-slide]')?.classList.toggle('hidden', !deck);
    const fallback = panel.querySelector('[data-preview-fallback]');
    if (fallback) {
      fallback.classList.toggle('hidden', deck);
      if (!deck) drawFallback(fallback, path);
    }
  }

  function drawFallback(root, path) {
    const name = path.split('/').pop();
    const ext = (name.split('.').pop() ?? '').toLowerCase();
    root.replaceChildren();

    if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'].includes(ext)) {
      const image = el('div', 'docimg', 'IMG');
      root.append(image);
      return;
    }

    const sheet = el('div', 'docsheet');
    if (['csv', 'xlsx', 'xls'].includes(ext)) {
      const head = el('div', 'docgrid');
      for (let cell = 0; cell < 12; cell += 1) head.append(el('span', cell < 3 ? 'on' : null));
      sheet.append(head);
    } else {
      sheet.append(el('div', 'dochead'));
      for (let line = 0; line < 6; line += 1) sheet.append(el('div', `docline${line === 5 ? ' short' : ''}`));
    }
    root.append(sheet, el('div', 'doclabel', `${ext.toUpperCase()} · ${t('Preview')}`));
  }

  function toggleFolder(folder, node) {
    if (!folder) return;
    const open = node.getAttribute('aria-expanded') !== 'false';
    const rows = $('#files').querySelectorAll(`[data-parent="${folder}"]`);

    node.setAttribute('aria-expanded', String(!open));
    node.textContent = node.textContent.replace(open ? '⌄' : '›', open ? '›' : '⌄');
    rows.forEach((row) => row.classList.toggle('hidden', open));
  }

  let slide = 1;
  function slideLabel() {
    return lang === 'zh' ? `第 ${slide} 页，共 12 页` : `Slide ${slide} of 12`;
  }

  function moveSlide(delta) {
    slide = Math.max(1, Math.min(12, slide + delta));
    const label = $('[data-slide]');
    if (label) label.textContent = slideLabel();
  }

  async function copyPath(path) {
    try {
      await navigator.clipboard.writeText(path);
      toast(`${t('Copy path')}: ${path}`);
    } catch {
      toast(path);
    }
  }

  document.addEventListener('click', (event) => {
    const trigger = event.target.closest('[data-action]');
    if (!trigger) return;
    const action = actions[trigger.dataset.action];
    if (!action) return;
    event.preventDefault();
    action(trigger);
  });

  $('#composer').addEventListener('submit', (event) => {
    event.preventDefault();
    sendMessage();
  });

  $('#msg').addEventListener('input', updateComposerState);

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && $('#sidebar').classList.contains('open')) {
      setSidebar(false);
    }
  });

  $('#msg').addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      sendMessage();
    }
  });

  // --- render ---

  function render() {
    const route = parseRoute();
    if (!route) {
      location.replace('#/');
      return;
    }

    const routeKey = route.chat
      ? `${route.project.id}:${route.chat.id}`
      : `${route.kind}:${route.project?.id ?? ''}`;
    if (lastRouteKey !== null && routeKey !== lastRouteKey) clearDraft();
    lastRouteKey = routeKey;

    view = route;
    const app = $('#app');
    app.classList.toggle('home-view', route.kind === 'home');
    app.classList.toggle('page-mode', ['home', 'project', 'new-project', 'settings'].includes(route.kind));
    app.classList.toggle('login-mode', route.kind === 'login');
    app.classList.toggle('show-right', ['files', 'status', 'preview'].includes(route.kind));
    setSidebar(false);
    $('#navChat').classList.toggle('on', route.kind === 'chat');
    $('#navFiles').classList.toggle('on', route.kind === 'files' || route.kind === 'preview');
    $('#navStatus').classList.toggle('on', route.kind === 'status');

    applyLanguage(document);
    renderSidebar();

    if (route.kind === 'login') {
      $('#thread').replaceChildren();
      renderPage();
      return;
    }

    renderHeader();
    renderThread();
    renderWorkspace();
    renderPage();

    if (route.kind === 'settings') {
      $('#languageSelect').value = lang;
    }
  }

  window.addEventListener('hashchange', render);

  if (!location.hash) {
    try {
      history.replaceState(null, '', '#/');
    } catch {
      location.hash = '/';
    }
  }
  render();
})();
