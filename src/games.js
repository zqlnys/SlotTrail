/* Local game management and read-only Steam integration. */
(function (root) {
  'use strict';
  root.SlotGames = ({
    $,
    tr,
    esc,
    time,
    button,
    option,
    attr,
    api,
    view,
    name,
    profile,
    show,
    close,
    footer,
    notice,
    update,
    render,
    matchPair,
    inWorker,
    showSteamLog,
    eventName,
    openDesktop,
  }) => {
    const S = root.SlotTrail;
    let catalog = null,
      chosen = null,
      adding = false,
      logData = null;
    const active = () => view()?.profiles?.find((v) => v.id === profile()?.id);
    const gameName = (p) => p.title || name(p.game);
    const slotName = (p) => p.alias || p.name;
    const app = () => active()?.appID || '';
    const list = () =>
      (view()?.profiles || []).slice().sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned));
    const accountLabel = (n) => tr('账号尾号 ', 'Account ending ') + n.slice(-4);
    const filter = (fields, value) =>
      fields.filter(Boolean).join(' ').toLowerCase().includes(value.toLowerCase().trim());
    const clear = () => {
      catalog = null;
      chosen = null;
      logData = null;
    };
    const caption = () =>
      `<div class="gameLabel"><b>${esc(slotName(active()))}</b><code>${esc(profile().path)}</code></div>`;
    function actions() {
      if (profile()?.session || profile()?.game === 'minecraft') return '';
      const launch = app() && view().live && profile().last?.after !== view().live.hash;
      return `<div class="steamBar">${button(app() ? 'steamRead' : 'steamBind', app() ? tr('读取 Steam 记录', 'Read Steam history') : tr('关联 Steam', 'Link Steam'), 'link')}
   ${app() ? `<span>·</span>${button('steamPage', tr('打开 Steam 库', 'Steam library'), 'link')}${launch ? button('playGame', tr('启动游戏', 'Launch game'), 'link', '', 'ico-game') : ''}<small>AppID ${esc(app())}</small>` : ''}</div>`;
    }
    function renderGames() {
      const rows = list().filter((p) =>
        filter([p.name, p.alias, gameName(p), p.appID, p.path], $('gameSearch').value)
      );
      $('managedList').innerHTML = rows.length
        ? rows
            .map(
              (p) => `<div class="managedRow ${p.id === profile()?.id ? 'current' : ''}"><div>
    <b>${p.pinned ? '★ ' : ''}${esc(slotName(p))}</b><small>${esc(gameName(p))} · ${p.count}${tr(' 份备份', ' backups')}${p.appID ? ' · ' + p.appID : ''}</small>
    <code>${esc(p.path)}</code></div>
    ${p.id === profile()?.id ? button('gameEdit', tr('编辑', 'Edit'), 'btn') : button('switchGame', tr('切换', 'Switch'), 'subtle', attr(p.id))}
   </div>`
            )
            .join('')
        : `<p>${tr('没有符合的存档。', 'No matching save.')}</p>`;
    }
    function manage() {
      show(
        tr('游戏管理', 'Games'),
        `<div class="line"><input type="search" id="gameSearch" aria-label="${tr('搜索存档', 'Search saves')}" placeholder="${tr('游戏名、存档名、路径或 AppID', 'Game, save, path or AppID')}" autocomplete="off"></div>
   <div id="managedList"></div>
   <div class="deskFoot">${button('add', tr('添加本地存档', 'Add local save'), 'btn', '', 'folder')}${button('steamAdd', tr('从 Steam 添加', 'Add from Steam'), 'btn solid')}</div>`,
        'games'
      );
      renderGames();
    }
    async function switchGame(id) {
      update(await api('switch', { id }));
      close();
      matchPair();
      render();
    }
    function edit() {
      const p = profile();
      show(
        tr('编辑游戏存档', 'Edit game save'),
        caption() +
          `<div class="deskForm">
    <label for="gameAlias">${tr('显示名称', 'Display name')}</label>
    <input id="gameAlias" maxlength="72" value="${esc(p.alias || '')}" placeholder="${esc(p.name)}">
    <label class="check"><input id="gamePinned" type="checkbox" ${p.pinned ? 'checked' : ''}><span>${tr('置顶这份存档', 'Pin this save')}</span></label>
    <p>${tr('只修改列表中的名称和顺序，磁盘上的文件名保持不变。', 'Only the name and order in this list change. The file on disk keeps its name.')}</p>
    </div>${footer('saveGameSettings', tr('保存', 'Save'))}`,
        'editGame'
      );
    }
    async function configure(steam = false) {
      const p = profile();
      const alias = steam ? p.alias : $('gameAlias').value.trim();
      const pinned = steam ? p.pinned : $('gamePinned').checked;
      const binding = steam ? selection() : p.steam;
      update(await api('configure', { alias, pinned, steam: binding }));
      close();
      render();
      notice(steam ? tr('Steam 关联已保存。', 'Steam link saved.') : tr('已保存。', 'Saved.'));
    }
    function steamForm(add = false) {
      clear();
      adding = add;
      const p = profile();
      const b = add ? {} : p.steam;
      show(
        add ? tr('从 Steam 添加', 'Add from Steam') : tr('关联 Steam', 'Link Steam'),
        (add ? '' : caption()) +
          `<div class="deskForm steamForm">
      <label for="steamRoot">${tr('Steam 安装目录', 'Steam folder')}</label>
      <div class="line"><input id="steamRoot" maxlength="4096" spellcheck="false" value="${esc(b.root || '')}" placeholder="${tr('留空自动查找', 'Auto-detect if empty')}">${button('chooseRoot', tr('浏览', 'Browse'), 'subtle')}${button('scanSteam', tr('读取游戏库', 'Read library'), 'btn')}</div>
      <div id="steamCatalog" hidden></div>
      <label for="steamLink">${tr('Steam 链接或 AppID', 'Steam link or AppID')}</label>
      <input id="steamLink" maxlength="2048" spellcheck="false" autocomplete="off" value="${esc(add ? '' : app())}" placeholder="https://store.steampowered.com/app/…">
      <div id="steamPicked"></div>
      <p>${tr('只读本机游戏库和所选账号的存档信息。不会登录 Steam、修改云存档或更改同步设置。', 'Reads local metadata only. No login or changes to Steam Cloud or sync settings.')}</p>
      <div id="steamPaths" hidden></div>
    </div>${footer(add ? 'steamFind' : 'saveSteam', add ? tr('查找存档', 'Find saves') : tr('保存关联', 'Save link'))}`,
        'steam'
      );
      if (!add && b.account) $('steamPicked').innerHTML = `<p>${esc(accountLabel(b.account))}</p>`;
    }
    function showCatalog() {
      const list = $('steamGameList');
      if (!list || !catalog) return;
      const matches = catalog.games.filter((g) => filter([g.name, g.appID], $('steamSearch').value));
      const rows = matches.slice(0, 120);
      list.innerHTML = rows.length
        ? rows
            .map(
              (g) => `<button class="steamGame" data-desk="selectSteam" ${attr(g.appID)}>
      <span>${esc(g.name || 'AppID ' + g.appID)}<small>${esc([g.appID, g.accounts.length ? g.accounts.length + tr(' 个账号', ' accounts') : '', g.updated ? time(g.updated) : ''].filter(Boolean).join(' · '))}</small></span>
      <small>${g.installed ? tr('已安装', 'Installed') : tr('本机记录', 'Local record')}</small></button>`
            )
            .join('') +
          (matches.length > rows.length
            ? `<small>${tr('还有更多游戏，请输入名称或 AppID。', 'Type a name or AppID to narrow the list.')}</small>`
            : '')
        : `<p>${tr('没有匹配的游戏。也可以粘贴 Steam 链接。', 'No match. You can paste a Steam link below.')}</p>`;
    }
    async function scan() {
      resetPicked(true);
      const c = await api('steamScan', { path: $('steamRoot').value.trim() });
      catalog = c;
      $('steamRoot').value = c.root;
      const box = $('steamCatalog');
      box.hidden = false;
      box.innerHTML = `<p>${c.libraries.length}${tr(' 个游戏库　', ' libraries　')}${c.games.length}${tr(' 款游戏', ' games')}${c.skipped ? tr('　跳过 ', '　Skipped ') + c.skipped : ''}${c.limited ? tr('　已达扫描上限', '　Scan limit reached') : ''}</p>
     <input id="steamSearch" type="search" autocomplete="off" placeholder="${tr('搜索游戏名或 AppID', 'Find game or AppID')}" aria-label="${tr('搜索 Steam 游戏', 'Search Steam games')}">
     <div id="steamGameList"></div>`;
      showCatalog();
      const current = $('steamLink').value.trim();
      if (c.games.some((g) => g.appID === current)) pick(current);
    }
    function resetPaths() {
      $('steamPaths').hidden = true;
      $('steamPaths').replaceChildren();
      if (adding) {
        $('doAction').dataset.desk = 'steamFind';
        $('doAction').textContent = tr('查找存档', 'Find saves');
      }
    }
    function resetPicked(clearList = false) {
      chosen = null;
      if (clearList) {
        catalog = null;
        $('steamCatalog').hidden = true;
        $('steamCatalog').replaceChildren();
      }
      $('steamPicked').replaceChildren();
      resetPaths();
    }
    function pick(id) {
      const g = catalog.games.find((v) => v.appID === id);
      if (!g) return;
      chosen = g;
      resetPaths();
      $('steamLink').value = id;
      const prev = profile()?.steam || {};
      const account =
        g.accounts.length === 1
          ? g.accounts[0]
          : !adding && prev.appID === id && prev.root === catalog.root
            ? prev.account
            : '';
      $('steamPicked').innerHTML =
        `<div class="targetBox"><b>${esc(g.name || 'AppID ' + g.appID)}</b>${g.library ? `<code>${esc(g.library)}</code>` : ''}</div>` +
        (g.accounts.length
          ? `<label for="steamAccount">${tr('读取哪个账号的本机缓存', 'Local cache account')}</label>
     <select id="steamAccount">${option('', tr('请选择账号', 'Choose account')) + g.accounts.map((v, i) => option(v, i + 1 + ' · ' + accountLabel(v), account === v)).join('')}</select>`
          : `<p>${tr('未找到本机账号缓存。', 'No local account cache for this game.')}</p>`);
      $('steamPicked').scrollIntoView({ block: 'nearest' });
    }
    function selection() {
      const b = profile()?.steam || {};
      const id = $('steamLink').value.trim(),
        root = $('steamRoot').value.trim();
      if (!id && adding) throw new Error('appid');
      const same = !adding && id === b.appID && root === (b.root || '');
      let account = $('steamAccount')?.value || '';
      if (chosen?.accounts?.length && !account) throw new Error('steam-account');
      if (!chosen && same) account = b.account || '';
      return { root, appID: id, account, name: chosen?.name || (same ? b.name : '') || '' };
    }
    async function find() {
      const options = await api('steamSaves', { steam: selection() });
      const paths = $('steamPaths');
      paths.hidden = false;
      paths.innerHTML =
        `<label for="steamPath">${tr('选择游戏正在使用的存档', 'Select the active save')}</label>` +
        (options.length
          ? `<select id="steamPathsList" aria-label="${tr('找到的存档', 'Discovered saves')}">${option('', tr('选择一份存档', 'Choose a save'))}${options.map((p) => option(p.path, time(p.modified) + ' · ' + p.path)).join('')}</select>`
          : `<p>${tr('默认目录里没找到这款游戏的存档，可以手动选择。', 'No save in the usual folders. Choose a file or folder.')}</p>`) +
        `<input id="steamPath" autocomplete="off" maxlength="4096" placeholder="${tr('粘贴本机存档的完整路径', 'Full path of the local save')}">
    <div class="line">${button('steamFile', tr('选择文件', 'Choose file'), 'btn')}${button('steamDir', tr('选择目录', 'Choose folder'), 'btn')}</div>`;
      $('doAction').dataset.desk = 'connectSteam';
      $('doAction').textContent = tr('添加存档', 'Add save');
      paths.scrollIntoView({ block: 'nearest' });
    }
    async function connect() {
      const path = $('steamPath').value.trim();
      if (!path) throw new Error('path');
      update(await api('connect', { path, steam: selection() }));
      close();
      matchPair();
      openDesktop('library');
      notice(tr('已添加存档。', 'Save added.'));
    }
    async function browse(op) {
      const item = await api('choose', { directory: op !== 'steamFile' });
      if (!item.path) return;
      if (op === 'chooseRoot') {
        $('steamRoot').value = item.path;
        await scan();
      } else $('steamPath').value = item.path;
    }

    function cacheSummary(history, file, issue) {
      if (history.cacheIssue) {
        if (history.cacheIssue === 'missing')
          return tr('本机没有这款游戏的缓存清单。', 'No local cache manifest for this game.');
        if (history.cacheIssue === 'limit')
          return tr('缓存清单超过 4 MiB。', 'The cache manifest exceeds 4 MiB.');
        return tr('缓存清单无法读取。', 'Could not read the local cache.');
      }
      if (issue || file.primary !== (view().live || view().raw)?.primary)
        return tr(
          '当前存档不可读或已有变化，刷新后再试。',
          'Save changed or unavailable. Refresh first.'
        );
      let cache;
      try {
        cache = S.cache.read(history.cache);
      } catch {
        return tr('缓存清单格式无法识别。', 'Unsupported cache manifest.');
      }
      if (cache.app !== history.appID)
        return tr('清单的 AppID 与游戏不符，已跳过。', 'AppID mismatch. Cache skipped.');
      const match = S.cache.match(cache, { a: file });
      if (match.status === 'matched') {
        const label =
          match.who === 'A'
            ? tr('主文件与本机缓存记录一致。', 'Main file matches the local cache record.')
            : tr(
                '主文件与缓存记录不同。可能是进度更新，不能据此判断损坏。',
                'The main file differs from the cache. It may simply have changed since syncing.'
              );
        return (
          label +
          (match.time ? tr('　记录时间 ', '　Recorded ') + time(match.time) : '') +
          (match.via === 'basename' ? tr('　按唯一文件名匹配', '　Matched by unique filename') : '')
        );
      }
      if (match.status === 'ambiguous')
        return tr(
          '清单中有多个同名文件，无法确定对应项。',
          'Multiple files have this name. No match selected.'
        );
      if (match.status === 'no-hash')
        return tr('清单缺少文件指纹或大小。', 'The record has no usable hash or size.');
      return tr('清单中没有找到这份存档。', 'Save not found in the local cache.');
    }
    async function readHistory() {
      let response;
      try {
        response = await api('steamRead');
      } catch (e) {
        if (['steam-root', 'steam-account', 'appid'].includes(e.message)) {
          steamForm();
          if (e.message === 'steam-account') await scan();
        }
        throw e;
      }
      const { history, file, fileIssue } = response;
      logData = history.log ? await inWorker('log', history.log) : null;
      const events = logData?.events || [];
      const lines = events
        .slice(-4)
        .reverse()
        .map(
          (ev) =>
            `<div class="steamEvent"><time>${esc(ev.stamp)}</time><span>${esc(eventName(ev.kind))}${ev.file ? `<code>${esc(ev.file)}</code>` : ''}</span></div>`
        )
        .join('');
      show(
        tr('Steam 本机记录', 'Steam on this PC'),
        caption() +
          `<section class="cacheResult"><b>AppID ${esc(history.appID)}${history.account ? ' · ' + esc(accountLabel(history.account)) : ''}</b>
     <p id="steamMatch">${esc(cacheSummary(history, file, fileIssue))}</p>
     <small>${tr('依据本机 remotecache.vdf。看不到云端当前文件。', 'Based on local remotecache.vdf. Live cloud data is unavailable.')}</small>
     </section>
     <section><b>${tr('最近的同步记录', 'Recent sync activity')}</b><p>${tr('本机所有账号中该游戏的日志。', 'This game across all accounts on this PC.')}${history.limited ? tr('只显示最近的部分日志。', 'Showing part of the recent log.') : ''}</p>
     ${lines || `<p>${history.logIssue && history.logIssue !== 'missing' ? tr('日志暂时无法读取，请稍后重试。', 'Could not read the log. Try again later.') : tr('没有找到对应的同步记录。', 'No matching sync activity.')}</p>`}</section>
     <div class="deskFoot">${button('steamBind', tr('更改关联', 'Edit link'), 'subtle')}${button('steamRead', tr('刷新', 'Refresh'), 'btn')}
     ${events.length ? button('showSteamLog', tr('查看完整记录', 'View timeline'), 'btn solid') : ''}</div>`,
        'steamHistory'
      );
    }
    function input(el) {
      if (['steamAccount', 'steamLink', 'steamRoot', 'steamPathsList', 'steamPath'].includes(el.id))
        notice();
      switch (el.id) {
        case 'gameSearch':
          renderGames();
          break;
        case 'steamSearch':
          showCatalog();
          break;
        case 'steamRoot':
          resetPicked(true);
          break;
        case 'steamLink':
          resetPicked();
          break;
        case 'steamAccount':
          resetPaths();
          break;
        case 'steamPathsList':
          if (el.value) $('steamPath').value = el.value;
          break;
      }
    }
    async function action(op, id) {
      switch (op) {
        case 'games':
          return manage();
        case 'switchGame':
          return switchGame(id);
        case 'gameEdit':
          return edit();
        case 'saveGameSettings':
          return configure();
        case 'steamBind':
          return steamForm();
        case 'steamAdd':
          return steamForm(true);
        case 'chooseRoot':
        case 'steamFile':
        case 'steamDir':
          return browse(op);
        case 'scanSteam':
          return scan();
        case 'selectSteam':
          return pick(id);
        case 'steamFind':
          return find();
        case 'connectSteam':
          return connect();
        case 'saveSteam':
          return configure(true);
        case 'steamRead':
          return readHistory();
        case 'showSteamLog': {
          const data = logData;
          close();
          return showSteamLog(data);
        }
        case 'saveFolder':
        case 'steamPage':
        case 'playGame':
          await api(op, { confirmed: true, expected: view().live?.hash });
          if (op === 'playGame')
            notice(
              tr(
                '已请求启动。请在游戏内载入当前存档，确认进度。',
                'Launch requested. Load the save and check your progress in the game.'
              )
            );
          break;
      }
    }
    return { app, gameName, slotName, list, actions, action, input, clear };
  };
})(globalThis);
