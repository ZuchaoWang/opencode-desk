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
      chats: [{ id: 'general', title: 'General questions', messages: [] }],
    },
    {
      id: SAMPLE_PROJECT_ID,
      name: 'Diabetes research',
      expanded: true,
      chats: [
        { id: SAMPLE_CHAT_ID, title: 'Prepare presentation', sample: true, messages: [] },
        { id: 'trials', title: 'Clinical trial analysis', messages: [] },
        { id: 'literature', title: 'Literature review', messages: [] },
        { id: 'guidelines', title: 'Compare treatment guidelines', messages: [] },
        { id: 'evidence', title: 'Summarize evidence', messages: [] },
        { id: 'references', title: 'Review references', messages: [] },
        { id: 'outline', title: 'Draft research outline', messages: [] },
        { id: 'questions', title: 'Initial research questions', messages: [] },
      ],
    },
    {
      id: 'statistics',
      name: 'Statistical analysis',
      expanded: false,
      chats: [
        { id: 'clean', title: 'Clean dataset', messages: [] },
        { id: 'regression', title: 'Regression analysis', messages: [] },
        { id: 'results', title: 'Review results', messages: [] },
      ],
    },
    {
      id: 'grant',
      name: 'Grant proposal',
      expanded: false,
      chats: [
        { id: 'draft', title: 'Draft proposal', messages: [] },
        { id: 'budget', title: 'Review budget', messages: [] },
      ],
    },
  ];

  // Prototype alternatives go before the hash, e.g. index.html?git=none&automations=empty#/…
  const examples = new URLSearchParams(location.search);
  const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const AUTOMATIONS = [
    {
      name: 'Daily literature review', status: 'Active', trigger: 'Every day at 09:00',
      zone: 'Asia/Shanghai', next: '12-04T09:00', last: '12-03T09:00', outcome: 'Fired',
      runs: 3, action: 'Sends a prompt', expires: '12-31T18:00', chat: 'literature',
      created: '11-30T15:10', updated: '12-03T09:00',
    },
    {
      name: 'Index incoming papers', status: 'Active', trigger: 'When library sends paper.added',
      zone: localZone,
      runs: 0, action: 'Runs code', created: '12-03T14:10', updated: '12-03T14:10',
    },
    {
      name: 'Refresh trial register', status: 'Paused', trigger: 'Every 5 minutes',
      zone: localZone, next: '12-03T12:05',
      last: '12-03T12:00', outcome: 'Failed', runs: 12, action: 'Runs a shell command',
      created: '12-03T11:00', updated: '12-03T12:01',
    },
    {
      name: 'Export evidence table', status: 'Done', trigger: 'Once, on 3 Dec 2026, 13:00',
      zone: localZone,
      last: '12-03T13:00', outcome: 'Late', runs: 1, action: 'Runs code',
      created: '12-02T16:45', updated: '12-03T13:00',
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
    'Thinking': '思考',
    'Study trends': '研究趋势',
    'Review process': '综述流程',
    'Papers': '论文',
    'Findings': '研究结果',
    'Slides': '幻灯片',
    'Activity': '活动',
    'First activity': '首次活动',
    'Last activity': '最近活动',
    '3 Dec 2026, 14:02': '2026年12月3日 14:02',
    '3 Dec 2026, 14:25': '2026年12月3日 14:25',
    '3 Dec 2026, 14:27': '2026年12月3日 14:27',
    'Git repository': 'Git 仓库',
    'No Git repository': '没有 Git 仓库',
    'Git information is unavailable': '无法读取 Git 信息',
    'No remote repository': '没有远程仓库',
    'No upstream branch': '未设置上游分支',
    'Detached HEAD': '当前未检出分支（HEAD 分离）',
    'As of the last fetch': '以上次获取的数据为准',
    'Not fetched yet': '尚未获取上游分支的信息',
    'Up to date with {upstream}': '与 {upstream} 一致',
    '2 ahead · 1 behind origin/main': '与 origin/main 相比，领先 2 次提交 · 落后 1 次提交',
    '2 ahead origin/main': '与 origin/main 相比，领先 2 次提交',
    '1 behind origin/main': '与 origin/main 相比，落后 1 次提交',
    '3 uncommitted changes': '3 项改动未提交',
    '2 uncommitted changes': '2 项改动未提交',
    '2 new': '新增 2 项',
    '2 modified · 1 new': '修改 2 项 · 新增 1 项',
    '1 modified · 1 deleted · 1 conflict': '修改 1 项 · 删除 1 项 · 1 项冲突',
    '0 uncommitted changes': '0 项改动未提交',
    'Update trial summary': '更新试验摘要',
    'No commits yet': '还没有提交记录',
    'Automations': '自动化任务',
    'No automations': '没有自动化任务',
    'Automations are not available on this server': '此服务器不支持自动化任务',
    'Automations are not available right now': '暂时无法读取自动化任务',
    'Daily literature review': '每日文献综述',
    'Index incoming papers': '为新论文建立索引',
    'Refresh trial register': '刷新试验登记表',
    'Export evidence table': '导出证据表',
    'Every day at 09:00': '每天 09:00 运行',
    'Every 5 minutes': '每 5 分钟运行一次',
    'When library sends paper.added': '当 library 发送 paper.added 时运行',
    'Once, on 3 Dec 2026, 13:00': '在 2026年12月3日 13:00 运行一次',
    'Active': '已启用', 'Paused': '已暂停', 'Done': '已结束',
    'Next run: ': '下次运行：', 'Last run: ': '上次运行：',
    'No next run scheduled': '未安排下次运行时间',
    'No next run while paused': '暂停期间没有下次运行',
    'Time zone: {zone}': '时区：{zone}',
    'Never run': '尚未运行',
    'Fired': '已触发', 'Late': '延迟运行', 'Skipped': '已跳过',
    'Disabled': '已停用', 'Failed': '失败', 'Expired': '已过期',
    'Sends a prompt': '发送提示词',
    'Runs code': '运行代码',
    'Runs a shell command': '执行 Shell 命令',
    'Expires: ': '到期时间：', 'Created in': '创建此任务的对话',
    'Created: ': '创建时间：', 'Updated: ': '更新时间：',
    'This browser cannot play this file': '此浏览器无法播放此文件',
    '12 slides': '12 张幻灯片',
    'Message': '消息',
    'Send message': '发送消息',
    'Stop': '停止',
    'Back to files': '返回文件',
    'Conversation views': '对话视图',
    'Project views': '项目视图',
    'Overview': '概览',
    'Folder': '文件夹',
    'Created': '创建时间',
    'Updated': '更新时间',
    '21 Dec 2026, 10:39': '2026年12月21日 10:39',
    '26 Dec 2026, 16:02': '2026年12月26日 16:02',
    'Previous slide': '上一页',
    'Next slide': '下一页',
    'Previous page': '上一页',
    'Next page': '下一页',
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
    'Home': '主页',
    'Upload': '上传',
    'Rename': '重命名',
    'Delete': '删除',
    'Actions': '操作',
    'Copy relative path': '复制相对路径',
    'Copied.': '已复制。',
    'Download': '下载',
    'Downloading…': '正在下载…',
    'Upload here': '上传到这里',
    'Uploading…': '正在上传…',
    'Primary agent': '主代理',
    'Subagents · 2': '子代理 · 2',
    'Subagent': '子代理',
    'Running': '运行中',
    'Completed': '已完成',
    'Idle': '空闲',
    'Message OpenCode…': '向 OpenCode 发送消息…',
    'OpenCode can make mistakes. Review important results.': 'OpenCode 可能出错，请核查重要结果。',
    'No files in this project yet.': '此项目暂无文件。',
  };

  let projects = loadProjects();
  let lang = localStorage.getItem(LANG_KEY) === 'zh' ? 'zh' : 'en';
  let view = { kind: 'home', project: null, chat: null };
  // No file is open until one is chosen. On New Chat it stays open while the
  // panel is left and shown again, until Back.
  let currentPath = '';
  let previewShown = false;
  let lastRouteKey = null;

  // --- short helpers ---

  const $ = (selector) => document.querySelector(selector);
  const $$ = (selector) => [...document.querySelectorAll(selector)];
  const t = (key) => (lang === 'zh' ? ZH[key] ?? key : key);
  const uniqueId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const projectPath = (project) => `/projects/${project.id}`;
  const projectFilesPath = (project) => `${projectPath(project)}/files`;
  const projectStatusPath = (project) => `${projectPath(project)}/status`;
  const projectPreviewPath = (project, path) =>
    `${projectFilesPath(project)}/${path.split('/').map(encodeURIComponent).join('/')}`;
  const chatPath = (project, chat) => `${projectPath(project)}/chats/${chat.id}`;
  const filesPath = (project, chat) => `${chatPath(project, chat)}/files`;
  const statusPath = (project, chat) => `${chatPath(project, chat)}/status`;
  const previewPath = (project, chat, path) =>
    `${filesPath(project, chat)}/${path.split('/').map(encodeURIComponent).join('/')}`;
  const findProject = (id) => projects.find((project) => project.id === id) ?? null;
  const PROJECT_PAGE_KINDS = ['project', 'project-files', 'project-status', 'project-preview'];
  const isProjectPageKind = (kind) => PROJECT_PAGE_KINDS.includes(kind);
  const isProjectPage = () => isProjectPageKind(view.kind);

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

  // Where the tree begins, against the box that scrolls it, and whether the
  // project's name is in view: the two readings that keep the tree in place
  // when the line above it changes height, as the application's view does.
  function treePlace() {
    const panel = $('#files');
    const tree = panel?.querySelector('.tree');
    const title = panel?.querySelector('.foldertitle');
    if (!panel || !tree || !title) return null;
    let box = tree;
    while (box !== null) {
      const { overflowY } = getComputedStyle(box);
      if (overflowY === 'auto' || overflowY === 'scroll') break;
      box = box.parentElement;
    }
    if (box === null) return null;
    const edge = box.getBoundingClientRect().top + box.clientTop;
    return {
      box,
      top: tree.getBoundingClientRect().top - edge,
      nameInView: title.getBoundingClientRect().bottom > edge,
    };
  }

  // The tree keeps its place when the line appears or goes away: the view
  // scrolls by the shift that is left after the browser's own adjustment,
  // unless the project's name is in view, where the line pushes the tree
  // down under the name. The application does the same; Chromium drops its
  // scroll anchoring when the anchor is a folder's chevron, and a browser
  // without anchoring would move the rows by the line's height.
  function holdTree(change) {
    const before = treePlace();
    change();
    const after = treePlace();
    if (!before || !after || after.top === before.top || before.nameInView) return;
    before.box.scrollTop += after.top - before.top;
  }

  // The sample project keeps file names only. Transfers last one second,
  // even when opening a preview redraws the panel.
  const uploadedPaths = new Set();
  const transfers = { upload: null, download: null };

  function drawTransfers() {
    const line = $('#files [data-download-line]');
    if (line) line.hidden = !transfers.download;
    const label = $('#files .upload span');
    if (label) {
      label.dataset.i18n = transfers.upload ? 'Uploading…' : 'Upload';
      label.textContent = t(label.dataset.i18n);
    }
    for (const button of $$('[data-action="upload"], [data-action="upload-here"]')) {
      button.disabled = Boolean(transfers.upload);
    }
  }

  function startTransfer(kind) {
    clearTimeout(transfers[kind]);
    transfers[kind] = setTimeout(() => {
      transfers[kind] = null;
      holdTree(drawTransfers);
    }, 1000);
    holdTree(drawTransfers);
  }

  function chooseFiles(folder = '') {
    const picker = $('#upload');
    if (!picker || transfers.upload) return;
    picker.value = '';
    picker.oncancel = () => { picker.onchange = null; };
    picker.onchange = () => {
      for (const file of picker.files) {
        const path = folder ? `${folder}/${file.name}` : file.name;
        uploadedPaths.add(path);
        addFileRow(path);
      }
      picker.value = '';
      picker.onchange = null;
      startTransfer('upload');
    };
    picker.click();
  }

  function addFileRow(path) {
    const tree = $('#files .tree');
    if ([...tree.children].some((row) => row.dataset.path === path)) return;
    const row = tree.querySelector('[data-action="open-file"]').closest('.filerow').cloneNode(true);
    const folder = path.includes('/') ? path.split('/')[0] : '';
    row.dataset.path = path;
    row.querySelector('.filename').textContent = path.split('/').pop();
    row.querySelector('.size')?.remove();
    row.querySelector('.rowmenubtn').setAttribute('aria-expanded', 'false');
    row.classList.remove('hidden');
    if (folder) {
      row.dataset.parent = folder;
      const toggle = tree.querySelector(`[data-folder="${folder}"]`);
      if (toggle.getAttribute('aria-expanded') === 'false') toggleFolder(folder, toggle);
      toggle.closest('.filerow').after(row);
    } else {
      delete row.dataset.parent;
      row.classList.remove('indent');
      tree.append(row);
    }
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
      if (parts[2] === 'files') {
        if (parts.length === 3) return { kind: 'project-files', project };
        const path = parts.slice(3).map((part) => {
          try {
            return decodeURIComponent(part);
          } catch {
            return part;
          }
        }).join('/');
        if (path) return { kind: 'project-preview', project, path };
      }
      if (parts[2] === 'status' && parts.length === 3) return { kind: 'project-status', project };
    }

    return null;
  }

  // --- sidebar ---

  function renderSidebar() {
    const root = $('#sidebarProjects');
    root.replaceChildren();

    for (const project of projects) {
      const row = el('div', 'project');
      if (view.project === project && isProjectPage()) row.classList.add('active');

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

    if (inConversation() || view.kind === 'draft') {
      crumb.textContent = `${view.project.name} / ${t('Conversation')}`;
      heading.textContent = view.chat?.title ?? t('New conversation');
    } else {
      crumb.textContent = '';
      heading.textContent = 'OpenCode Desk';
    }
  }

  function appendMessage(thread, message, pending = false) {
    // Older saved chats contain only strings, without a send time.
    if (message.createdAt) {
      const sent = new Date(message.createdAt);
      const time = el('time');
      time.dateTime = sent.toISOString();
      time.textContent = sent.toLocaleString(lang === 'zh' ? 'zh-CN' : 'en-GB', {
        day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
      });
      thread.append(time);
    }
    const bubble = el('div', 'user', message.text ?? message);
    if (pending) {
      bubble.classList.add('pending');
      bubble.dataset.pending = '';
    }
    thread.append(bubble);
  }

  function appendFigures(root) {
    root.append(template('tpl-figure'), template('tpl-diagram'));
  }

  // --- the thinking line ---

  // The line waits this long, so that the pause between two visible steps
  // does not make it flicker.
  const THINKING_DELAY = 1000;

  // When the turn on screen began to show nothing, or null when no such turn
  // runs. The prototype has no replies: such a turn lasts until Stop or until
  // the user leaves the conversation.
  let thinkingSince = null;
  let thinkingTimer = null;
  // Set by a first send, so that the turn starts once its conversation renders.
  let startThinking = false;

  function formatThinking(milliseconds) {
    if (milliseconds < 60000) return `${(milliseconds / 1000).toFixed(1)}s`;
    const total = Math.floor(milliseconds / 1000);
    return `${Math.floor(total / 60)}m ${String(total % 60).padStart(2, '0')}s`;
  }

  // Draws the line at the end of the transcript; true when it was just added.
  function drawThinking() {
    if (thinkingSince === null || !inConversation()) return false;
    const thread = $('#thread');
    let added = false;
    if (!thread.querySelector('[data-thinking]')) {
      if (Date.now() - thinkingSince < THINKING_DELAY) return false;
      thread.append(template('tpl-thinking'));
      added = true;
    }
    const duration = formatThinking(Math.max(0, Date.now() - thinkingSince));
    const node = thread.querySelector('[data-thinking-text]');
    node.textContent = lang === 'zh' ? `思考中… ${duration}` : `Thinking… ${duration}`;
    return added;
  }

  function tickThinking() {
    clearInterval(thinkingTimer);
    thinkingTimer = null;
    if (thinkingSince === null || !inConversation()) return;
    const draw = () => {
      if (thinkingSince === null || !inConversation()) {
        clearInterval(thinkingTimer);
        return;
      }
      if (drawThinking()) $('#scroll').scrollTop = $('#scroll').scrollHeight;
    };
    draw();
    thinkingTimer = setInterval(draw, 100);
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
      appendFigures(thread.querySelector('[data-markdown-figures]'));
      thread.querySelector('[data-runtime]').textContent = view.chat.stopped
        ? t('Stopped')
        : `${t('Running')} · 8s`;
    }

    for (const message of view.chat.messages) appendMessage(thread, message);
    for (const item of view.chat.pending ?? []) appendMessage(thread, item, true);

    if (!thread.childElementCount) thread.append(template('tpl-draft'));
    applyLanguage(thread);
    updateComposerState();
    tickThinking();

    const scroll = $('#scroll');
    scroll.scrollTop = scroll.scrollHeight;
  }

  function inConversation() {
    return ['chat', 'files', 'status', 'preview'].includes(view.kind);
  }

  function isRunning() {
    if (!inConversation()) return false;
    return thinkingSince !== null || (view.chat.sample && !view.chat.stopped);
  }

  function updateComposerState() {
    const input = $('#msg');
    $('#stopBtn').classList.toggle('hidden', !isRunning());
    $('#sendBtn').disabled = !input.value.trim();

    resizeComposer(input);
  }

  function resizeComposer(input) {
    if (!input.clientWidth) return;
    input.style.height = '';
    input.style.overflowY = 'hidden';
    input.style.height = `${input.scrollHeight}px`;
    input.style.overflowY = input.scrollHeight > input.clientHeight ? 'auto' : 'hidden';
  }

  // --- files and status panel ---

  function renderFiles() {
    closeRowMenu();
    const files = $('#files');
    files.replaceChildren();

    // A browser drawn anew has no file open; a preview's address opens one below.
    currentPath = '';
    showPreview(false);

    if (view.project && view.project.id === SAMPLE_PROJECT_ID) {
      files.append(template('tpl-files-sample'));
      for (const path of uploadedPaths) addFileRow(path);
      drawTransfers();
      applyLanguage(files);
      slide = 1;
      const label = files.querySelector('[data-slide]');
      if (label) label.textContent = slideLabel();
      page = 1;
      const pageNode = files.querySelector('[data-page]');
      if (pageNode) pageNode.textContent = pageLabel();
      if (view.kind === 'preview' || view.kind === 'project-preview') openFile(view.path);
      return;
    }

    const project = view.project;
    const header = el('div', 'foldertitle');
    header.append(el('span', null, `▱  ${project ? project.name : t('Workspace')}`));
    const upload = el('button', 'upload', `↑ ${t('Upload')}`);
    upload.type = 'button';
    upload.dataset.action = 'upload';
    header.append(upload);
    files.append(header, el('p', 'muted', t('No files in this project yet.')));
  }

  // The sample dates are wall-clock readings in 2026, not instants to convert.
  function sampleTime(value) {
    return new Date(`2026-${value}Z`).toLocaleString(lang === 'zh' ? 'zh-CN' : 'en-GB', {
      timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
    });
  }

  function gitSection() {
    const section = el('section', 'statusbox project-status');
    section.append(el('h4', null, t('Git repository')));
    const state = examples.get('git') || (view.project.id === SAMPLE_PROJECT_ID ? 'ready' : 'local');
    function row(text, note) {
      const line = el('div', 'git-row');
      line.append(text);
      if (note) line.append(el('div', 'muted', note));
      section.append(line);
      return line;
    }
    if (state === 'none' || state === 'unavailable') {
      section.append(el('div', 'muted', t(state === 'none' ? 'No Git repository' : 'Git information is unavailable')));
      return section;
    }
    if (state === 'local' || state === 'unborn-changes') {
      row(t('No remote repository'));
      row(el('strong', null, 'main'));
      // One staged file and one untracked file, both new.
      if (state === 'unborn-changes') row(t('2 uncommitted changes'), t('2 new'));
      else row(t('0 uncommitted changes'));
      row(t('No commits yet'));
      return section;
    }
    const lab = 'git.example.org/lab/diabetes';
    const tracked = state === 'tracked-fork' ? 'upstream' : 'origin';
    const origin = { name: 'origin', address: 'git.example.org/me/diabetes', web: false };
    const upstream = { name: 'upstream', address: lab, web: true };
    const remotes = state === 'tracked-fork' ? [upstream, origin]
      : state === 'two-remotes' ? [origin, upstream]
      : [{ name: 'origin', address: lab, web: state !== 'ssh' }];
    for (const { name, address, web } of remotes) {
      const remote = row(el('strong', null, name));
      if (web) {
        const link = el('a', null, address);
        link.href = `https://${address}`;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        remote.append(' · ', link);
      } else remote.append(' · ', address);
    }
    if (state === 'detached') row(t('Detached HEAD'));
    else if (state === 'no-upstream' || state === 'two-remotes') row(el('strong', null, 'main'), t('No upstream branch'));
    else {
      row(el('strong', null, 'main')).append(` → ${tracked}/main`);
      const comparisons = new Map([
        ['current', 'Up to date with {upstream}'], ['tracked-fork', 'Up to date with {upstream}'], ['unfetched', 'Not fetched yet'],
        ['ahead', '2 ahead origin/main'], ['behind', '1 behind origin/main'],
      ]);
      const note = state === 'unfetched' ? null : t('As of the last fetch');
      row(t(comparisons.get(state) ?? '2 ahead · 1 behind origin/main').replace('{upstream}', `${tracked}/main`), note);
    }
    row(t('3 uncommitted changes'), t(state === 'conflicts' ? '1 modified · 1 deleted · 1 conflict' : '2 modified · 1 new'));
    const subject = el('span', 'commit-subject', t('Update trial summary'));
    subject.title = subject.textContent;
    row(subject, `47dc9af · ${sampleTime('12-03T13:50')}`);
    return section;
  }

  function automationRow(item) {
    const row = template('tpl-automation');
    const zone = item.zone === localZone ? '' : ` (${item.zone})`;
    const time = (value) => sampleTime(value) + zone;
    row.querySelector('strong').textContent = t(item.name);
    row.querySelector('.dot').dataset.state = item.status;
    row.querySelector('.automation-status').append(t(item.status));
    row.querySelector('[data-trigger]').textContent = t(item.trigger) + zone;
    row.querySelector('[data-next]').textContent = item.status === 'Paused' ? t('No next run while paused')
      : item.next ? t('Next run: ') + time(item.next) : t('No next run scheduled');

    const details = row.querySelector('.automation-details');
    const example = examples.get('outcome');
    const outcome = item === AUTOMATIONS[0] && ['Skipped', 'Disabled', 'Expired'].includes(example)
      ? example : item.outcome;
    const last = item.last ? `${t('Last run: ')}${time(item.last)} · ${t(outcome)}` : t('Never run');
    const runs = lang === 'zh' ? `已运行 ${item.runs} 次` : `${item.runs} ${item.runs === 1 ? 'run' : 'runs'}`;
    details.append(el('div', null, last), el('div', null, `${runs} · ${t(item.action)}`));
    details.append(el('div', null, t('Time zone: {zone}').replace('{zone}', item.zone)));
    if (item.expires) details.append(el('div', null, t('Expires: ') + time(item.expires)));
    const chat = view.project.chats.find((chat) => chat.id === item.chat);
    if (chat) {
      const link = el('a', null, chat.title);
      link.href = `#${chatPath(view.project, chat)}`;
      const source = el('div', null, `${t('Created in')} `);
      source.append(link);
      details.append(source);
    }
    details.append(el('div', 'muted', t('Created: ') + time(item.created)), el('div', 'muted', t('Updated: ') + time(item.updated)));
    return row;
  }

  function automationsSection() {
    const section = el('section', 'statusbox project-status');
    const state = examples.get('automations');
    const items = view.project.id === SAMPLE_PROJECT_ID && state !== 'empty' ? AUTOMATIONS : [];
    const heading = el('h4', null, t('Automations'));
    section.append(heading);
    if (state === 'unsupported' || state === 'unavailable') {
      section.append(el('div', 'muted', t(state === 'unsupported'
        ? 'Automations are not available on this server' : 'Automations are not available right now')));
    } else {
      heading.append(` · ${items.length}`);
      if (!items.length) section.append(el('div', 'muted', t('No automations')));
      for (const item of items) section.append(automationRow(item));
    }
    return section;
  }

  function renderStatus() {
    const status = $('#status');
    status.replaceChildren();
    if (!view.project) return;

    if (isProjectPage()) {
      status.append(template('tpl-project-folder'), gitSection(), automationsSection());
      applyLanguage(status);
      return;
    }

    const chat = view.chat;
    const sample = Boolean(chat?.sample);
    if (chat) {
      const activity = template('tpl-activity');
      if (!sample) activity.querySelector('[data-last-activity]').dataset.i18n = '3 Dec 2026, 14:25';
      status.append(activity);
    }
    status.append(gitSection(), template(sample ? 'tpl-status-sample' : 'tpl-status-idle'), automationsSection());
    applyLanguage(status);

    if (sample && chat.stopped) {
      const state = status.querySelector('[data-agent-state]');
      state.textContent = t('Stopped');
      state.dataset.i18n = 'Stopped';
      status.querySelector('[data-agent-time]').textContent = '';
    }
  }

  // The panel is marked while the Files view shows an opened file. Both
  // layouts read the mark, as the application's panel body does.
  function markPreview() {
    const shown = previewShown && !$('#files').classList.contains('hidden');
    $('#workspace').classList.toggle('preview-mode', shown);
  }

  function showPreview(shown) {
    previewShown = shown;
    markPreview();
  }

  function setPanel(name) {
    for (const panel of ['files', 'status']) {
      $(`#${panel}`).classList.toggle('hidden', panel !== name);
    }
    $('#tabFiles').classList.toggle('selected', name === 'files');
    $('#tabStatus').classList.toggle('selected', name === 'status');
    $('#tabFiles').setAttribute('aria-selected', String(name === 'files'));
    $('#tabStatus').setAttribute('aria-selected', String(name === 'status'));
    markPreview();
  }

  function renderWorkspace() {
    renderFiles();
    renderStatus();
    const onStatus = view.kind === 'status' || view.kind === 'project-status';
    setPanel(onStatus ? 'status' : 'files');
    const viewsLabel = isProjectPage() ? 'Project views' : 'Conversation views';
    const tablist = $('#workspace .tabs');
    tablist.dataset.i18nAria = viewsLabel;
    tablist.setAttribute('aria-label', t(viewsLabel));
    $('#workspace').classList.toggle('hidden', view.kind === 'home' || view.kind === 'login');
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
      resizeComposer($('#msg'));
      $('#navChat').classList.add('on');
      $('#navFiles').classList.remove('on');
      $('#navStatus').classList.remove('on');
    }
  }

  function showFiles(afterBack = false) {
    if (isProjectPage()) {
      go(projectFilesPath(view.project));
    } else if (inConversation()) {
      go(filesPath(view.project, view.chat));
    } else if (view.kind === 'draft') {
      // On New Chat an opened file stays open while the panel is left and
      // shown again; only Back draws the browser anew, without it.
      if (afterBack || !previewShown) renderFiles();
      setMobileView('files');
    }
  }

  function showStatus() {
    if (isProjectPage()) {
      go(projectStatusPath(view.project));
    } else if (inConversation()) {
      go(statusPath(view.project, view.chat));
    } else if (view.kind === 'draft') {
      renderStatus();
      setMobileView('status');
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
    } else if (isProjectPage()) {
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

  // A message sent while a turn runs waits in OpenCode's inbox: it shows at
  // once as a dimmed pending message, then joins the transcript when the
  // agent takes it at its next step. The prototype has no agent steps, so the
  // delivery stands for the next step after this short pause.
  const PENDING_DELIVERY_MS = 1400;
  let pendingSeq = 0;

  function scheduleDelivery(chat, item) {
    setTimeout(() => {
      if (chat.stopped) return;
      const pending = chat.pending ?? [];
      const index = pending.findIndex((candidate) => candidate.id === item.id);
      if (index === -1) return;
      pending.splice(index, 1);
      if (pending.length === 0) delete chat.pending;
      chat.messages.push(item);
      saveProjects();
      if (inConversation() && view.chat === chat) {
        renderThread();
        renderStatus();
      }
    }, PENDING_DELIVERY_MS);
  }

  function sendMessage() {
    const text = currentDraftText();
    if (!text) return;
    const message = { text, createdAt: Date.now() };

    if (view.kind === 'draft') {
      const chat = { id: uniqueId(), title: text.slice(0, 48), messages: [message] };
      view.project.chats.unshift(chat);
      view.project.expanded = true;
      saveProjects();
      clearDraft();
      // The route change renders the new conversation: the turn starts there.
      startThinking = true;
      go(chatPath(view.project, chat));
      return;
    }

    if (!inConversation()) return;

    const running = isRunning();
    if (running) {
      const item = { id: `pending-${++pendingSeq}`, ...message };
      view.chat.pending = [...(view.chat.pending ?? []), item];
      scheduleDelivery(view.chat, item);
    } else {
      view.chat.messages.push(message);
    }
    // The new turn shows nothing until Stop, and the thinking line stands for
    // it. In the sample conversation a tool call still runs, and its row
    // reports the turn.
    if (!running && !(view.chat.sample && !view.chat.stopped)) thinkingSince = Date.now();
    saveProjects();
    clearDraft();
    renderThread();
    renderStatus();
    toast(running ? t('Sent — applied at the next step') : t('Message sent'));
  }

  function stopRun() {
    if (!inConversation()) return;
    thinkingSince = null;
    view.chat.stopped = true;
    saveProjects();
    renderThread();
    renderStatus();
    toast(t('Execution stopped — demo'));
  }

  // --- the menu of a file row ---

  let rowMenu = null;

  function closeRowMenu() {
    if (!rowMenu) return;
    rowMenu.menu.remove();
    rowMenu.button.setAttribute('aria-expanded', 'false');
    rowMenu = null;
  }

  function openRowMenu(button) {
    closeRowMenu();
    const row = button.closest('.filerow');
    const path = row.dataset.path;
    const folder = row.querySelector('[data-folder]');
    const menu = el('div', 'rowmenu');
    menu.setAttribute('role', 'menu');
    const items = folder
      ? [['upload-here', 'Upload here'], ['rename-entry', 'Rename']]
      : [['rename-entry', 'Rename'], ['copy-relative-path', 'Copy relative path'], ['download', 'Download']];
    items.push(['delete-entry', 'Delete']);
    for (const [action, label] of items) {
      const danger = action === 'delete-entry';
      const item = el('button', danger ? 'rowmenuitem danger' : 'rowmenuitem', t(label));
      item.type = 'button';
      item.setAttribute('role', 'menuitem');
      item.dataset.action = action;
      item.dataset.path = path;
      menu.append(item);
    }
    document.body.append(menu);
    drawTransfers();
    // Under the button, right edges together and inside the window; above
    // the button when the window ends below it.
    const box = button.getBoundingClientRect();
    const { width, height } = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(box.right - width, window.innerWidth - width - 8))}px`;
    menu.style.top = `${box.bottom + height + 8 > window.innerHeight ? box.top - height - 4 : box.bottom + 4}px`;
    button.setAttribute('aria-expanded', 'true');
    rowMenu = { menu, button };
  }

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !rowMenu) return;
    const button = rowMenu.button;
    closeRowMenu();
    button.focus();
  });

  // --- delegated actions ---

  const actions = {
    home: () => go('/'),
    'new-project': () => go('/new-project'),
    settings: () => go('/settings'),
    logout: () => go('/login'),
    'new-chat': () => view.project && go(`${projectPath(view.project)}/new-chat`),
    'project-overview': () => view.project && go(projectPath(view.project)),
    'show-chat': showChat,
    'panel-files': () => showFiles(),
    'close-preview': () => showFiles(true),
    'panel-status': showStatus,
    'toggle-automation': (node) => {
      const expanded = node.getAttribute('aria-expanded') === 'true';
      node.setAttribute('aria-expanded', String(!expanded));
      node.querySelector('.chevron').textContent = expanded ? '›' : '⌄';
      node.nextElementSibling.hidden = expanded;
    },
    stop: stopRun,
    upload: () => chooseFiles(),
    'upload-here': (node) => chooseFiles(node.dataset.path),
    'row-menu': (node) => openRowMenu(node),
    download: () => startTransfer('download'),
    'copy-relative-path': (node) => copyPath(node.dataset.path ?? currentPath),
    'rename-entry': () => toast(`${t('Rename')} — demo`),
    'delete-entry': () => toast(`${t('Delete')} — demo`),
    'preview-file': (node) => openSelected(node.dataset.path ?? currentPath),
    'open-file': (node) => openSelected(node.closest('.filerow')?.dataset.path),
    'toggle-folder': (node) => toggleFolder(node.dataset.folder, node),
    'slide-prev': () => moveSlide(-1),
    'slide-next': () => moveSlide(1),
    'page-prev': () => movePage(-1),
    'page-next': () => movePage(1),
  };

  function openSelected(path) {
    if (view.kind === 'draft') {
      setMobileView('files');
      openFile(path);
      return;
    }
    if (isProjectPage()) {
      go(projectPreviewPath(view.project, path));
      return;
    }
    go(previewPath(view.project, view.chat, path));
  }

  function openFile(path) {
    if (!path) return;
    currentPath = path;
    showPreview(true);

    const panel = $('#files');
    if (!$('#composer').contains(document.activeElement)) panel.querySelector('.preview-back')?.focus();

    const label = panel.querySelector('[data-preview-name]');
    if (label) label.textContent = path.split('/').pop();

    const deck = /\.pptx?$/i.test(path);
    const pdf = /\.pdf$/i.test(path);
    panel.querySelector('[data-preview-slide]')?.classList.toggle('hidden', !deck);
    panel.querySelector('[data-preview-page]')?.classList.toggle('hidden', !pdf);
    if (pdf) drawPage();
    const fallback = panel.querySelector('[data-preview-fallback]');
    if (fallback) {
      fallback.classList.toggle('hidden', deck || pdf);
      if (!deck && !pdf) drawFallback(fallback, path);
    }
  }

  function drawFallback(root, path) {
    const name = path.split('/').pop();
    const ext = (name.split('.').pop() ?? '').toLowerCase();
    root.replaceChildren();

    if (path === 'output/rehearsal.mov') {
      root.append(el('div', 'muted', t('This browser cannot play this file')));
      return;
    }
    if (ext === 'webm' || ext === 'wav') {
      const player = el(ext === 'webm' ? 'video' : 'audio');
      player.controls = true;
      player.playsInline = true;
      player.setAttribute('aria-label', name);
      root.append(player);
      return;
    }

    if (path === 'output/figure-1.png') {
      root.append(template('tpl-figure'));
      applyLanguage(root);
      return;
    }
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
    if (path === 'output/slides-outline.md') {
      appendFigures(sheet);
      applyLanguage(sheet);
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

  let page = 1;
  function pageLabel() {
    return lang === 'zh' ? `第 ${page} 页，共 9 页` : `Page ${page} of 9`;
  }

  // The sheet redraws per page with a varying line count, so turning the
  // page changes the sheet as well as the label.
  function drawPage() {
    const sheet = $('[data-page-sheet]');
    if (!sheet) return;
    sheet.replaceChildren();
    sheet.append(el('div', 'dochead'));
    const lines = 5 + (page % 3);
    for (let line = 0; line < lines; line += 1) {
      sheet.append(el('div', `docline${line % 4 === 3 ? ' short' : ''}`));
    }
    sheet.append(el('div', 'docpagenum', String(page)));
  }

  function movePage(delta) {
    page = Math.max(1, Math.min(9, page + delta));
    const label = $('[data-page]');
    if (label) label.textContent = pageLabel();
    drawPage();
  }

  async function copyPath(path) {
    try {
      await navigator.clipboard.writeText(path);
      toast(`${t('Copied.')} ${path}`);
    } catch {
      toast(path);
    }
  }

  document.addEventListener('click', (event) => {
    const trigger = event.target.closest('[data-action]');
    // A click anywhere else closes the menu of a file row.
    if (!trigger) {
      closeRowMenu();
      return;
    }
    const action = actions[trigger.dataset.action];
    if (!action) return;
    event.preventDefault();
    // An item runs its action and the menu goes with it; the button that
    // opens a menu has opened its own.
    if (trigger.dataset.action !== 'row-menu') closeRowMenu();
    action(trigger);
  });

  $('#composer').addEventListener('submit', (event) => {
    event.preventDefault();
    sendMessage();
  });

  $('#msg').addEventListener('input', updateComposerState);
  window.addEventListener('resize', () => resizeComposer($('#msg')));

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
      : isProjectPageKind(route.kind)
        ? `project:${route.project.id}`
        : `${route.kind}:${route.project?.id ?? ''}`;
    if (lastRouteKey !== null && routeKey !== lastRouteKey) {
      $('#status').scrollTop = 0;
      clearDraft();
      thinkingSince = null;
    }
    lastRouteKey = routeKey;
    if (startThinking) {
      startThinking = false;
      thinkingSince = Date.now();
    }

    view = route;
    const app = $('#app');
    const projectPage = isProjectPageKind(route.kind);
    app.classList.toggle('home-view', route.kind === 'home');
    app.classList.toggle('page-mode', ['home', 'new-project', 'settings'].includes(route.kind));
    app.classList.toggle('project-mode', projectPage);
    app.classList.toggle('login-mode', route.kind === 'login');
    app.classList.toggle('show-right', [
      'files', 'status', 'preview', 'project-files', 'project-status', 'project-preview',
    ].includes(route.kind));
    $('#mobileBar').classList.toggle('hidden', projectPage);
    $('#projectBar').classList.toggle('hidden', !projectPage);
    $('#navChat').classList.toggle('on', route.kind === 'chat');
    $('#navFiles').classList.toggle('on', route.kind === 'files' || route.kind === 'preview');
    $('#navStatus').classList.toggle('on', route.kind === 'status');
    $('#navOverview').classList.toggle('on', route.kind === 'project');
    $('#navProjectFiles').classList.toggle('on', route.kind === 'project-files' || route.kind === 'project-preview');
    $('#navProjectStatus').classList.toggle('on', route.kind === 'project-status');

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
