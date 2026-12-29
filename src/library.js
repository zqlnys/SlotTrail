/* The standalone page cannot talk to the file service. Its UI is activated only
 * by the local executable and a new per-launch browser session. */
(function (root) {
  'use strict';
  if (
    !document.querySelector('meta[name="slot-desktop"]') ||
    location.hostname !== '127.0.0.1' ||
    location.protocol !== 'http:'
  )
    return;
  root.SlotManager = ({
    $,
    tr,
    esc,
    icon,
    time,
    size,
    openDesktop,
    showManagedFiles,
    showSteamLog,
    eventName,
    progress,
    inWorker,
    mode,
  }) => {
    const content = $('deskContent'),
      dialog = $('deskDialog');
    let sessionKey = new URLSearchParams(location.hash.slice(1)).get('session');
    try {
      if (sessionKey) {
        sessionStorage.setItem('slot-key', sessionKey);
        history.replaceState(null, '', '/');
      } else sessionKey = sessionStorage.getItem('slot-key');
    } catch {}
    let state = null,
      pending = false,
      shots = {},
      stream = null,
      feedDelay = null,
      expecting = null,
      choiceA = 'live',
      choiceB = '',
      appID = '',
      confirmTask = null,
      filter = 'all',
      loadedSession = '';
    let rows = 25,
      metrics = new Map(),
      candidateSlot = 'B',
      slotPath = '';
    const text = (id, t) => {
      $(id).textContent = t;
    };
    const profile = () => state?.active;
    const session = () => profile()?.session;
    const activeTrial = () => ['a', 'b'].includes(session()?.phase);
    const name = (game) =>
      ({
        stardew: tr('星露谷物语', 'Stardew Valley'),
        minecraft: 'Minecraft',
        rimworld: 'RimWorld',
        other: tr('本地游戏', 'Local game'),
        steam: 'Steam',
        openttd: 'OpenTTD',
      })[game] || game;
    const kinds = {
      manual: ['手动存档', 'Manual save'],
      game: ['游戏自动备份', 'In-game backup'],
      original: ['实况前存档', 'Before review'],
      repair: ['恢复副本', 'Recovery copy'],
      quarantine: ['写回前原件', 'Original before restore'],
      previous: ['覆盖前备份', 'Before overwrite'],
      retained: ['保留版本', 'Kept version'],
      unchosen: ['未选版本', 'Other version'],
      cancelled: ['已取消的对比', 'Cancelled review'],
      played: ['试玩存档', 'Trial save'],
      import: ['外部存档', 'Imported'],
      current: ['当前存档', 'Current save'],
    };
    const kindName = (v) => tr(...(kinds[v.kind] || kinds.current)) + (v.side ? ' ' + v.side : '');
    const title = (v) =>
      v?.label || (session() && v.kind === 'current' ? tr('实况前存档', 'Before review') : kindName(v));
    const entry = (id) =>
      id === 'live' && state.live
        ? { ...state.live, id, kind: 'current' }
        : profile()?.entries.find((v) => v.id === id);
    const bytes = (n) => (n > 1073741824 ? (n / 1073741824).toFixed(2) + ' GiB' : size(n));
    const short = (x) => x.slice(0, 10);
    const button = (op, label, style = 'btn', attrs = '', symbol = '') =>
      `<button type="button" data-desk="${op}" class="${style}" ${attrs}>${symbol ? icon(symbol) : ''}${esc(label)}</button>`;
    const option = (value, label, selected = false) =>
      `<option value="${esc(value)}" ${selected ? 'selected' : ''}>${esc(label)}</option>`;
    const attr = (id) => 'data-id="' + esc(id) + '"';
    const errors = {
      'wrong-archive': [
        '与入库记录不一致，未采用这份文件。',
        'This copy differs from the archived snapshot.',
      ],
      replica: [
        '已修复的备份再次损坏。保留备份目录，改用其他版本。',
        'The replica is damaged too. Keep the backup folder and use a different version.',
      ],
      'unsafe-copy': [
        '这份存档没有通过校验，已停止写入。',
        'The save failed validation. No changes made.',
      ],
      'not-damaged': ['没有发现可修复的问题。', 'No repairable issue found.'],
      unrepairable: [
        '没有找到可用的副本。原件未修改。',
        'No usable copy found. The original is unchanged.',
      ],
      'wrong-app': ['这个 AppID 与当前游戏不符。', 'This AppID belongs to a different game.'],
      'steam-root': [
        '未找到 Steam。请选择含 steamapps 或 userdata 的 Steam 目录。',
        'Select the Steam folder containing steamapps or userdata.',
      ],
      'steam-account': [
        '请选择与这份存档对应的 Steam 账号。',
        'Choose the Steam account for this save.',
      ],
      library: [
        '备份索引发生变化。请关闭程序并检查备份库，保留所有原文件。',
        'The backup index changed. Exit, inspect the library and preserve all files.',
      ],
      'large-export': [
        '大于 512 MiB 的备份请使用支持另存为的桌面浏览器导出。',
        'For backups over 512 MiB use a desktop browser with a file save picker.',
      ],
      appid: [
        '请输入 Steam AppID，或手动启动游戏。',
        'Enter a Steam AppID or launch the game manually.',
      ],
      open: [
        '无法打开备份库。可复制下方路径手动打开。',
        'Unable to open the library. Copy its path to open it manually.',
      ],
      busy: ['已有一个选择窗口打开。', 'Another file picker is open.'],
      slot: ['请先添加存档。', 'Add a save first.'],
      io: [
        '文件读写失败，请检查剩余空间和访问权限。',
        'File operation failed. Check permissions and free space.',
      ],
      request: ['操作无效，请刷新。', 'Invalid action. Refresh the page.'],
      missing: [
        '找不到原路径。请检查存档是否已被移动。',
        'The original path is unavailable. Check whether the save moved.',
      ],
      format: [
        '请选择对应的存档格式。支持 .rws、.sav、.sl2 等，世界存档请选完整目录。',
        'Choose a matching save format, such as .rws, .sav or .sl2. Select entire world folders.',
      ],
      folder: [
        '请选择单个农场或世界目录，不要选择整个 Saves 目录。',
        'Choose one farm or world folder inside Saves.',
      ],
      world: ['世界目录不完整。请检查 level.dat 和世界数据。', 'World data or level.dat is missing.'],
      edition: ['Java 版与基岩版不能互换存档。', 'Java and Bedrock saves cannot be interchanged.'],
      farm: [
        '缺少同名农场主文件或 SaveGameInfo。请检查所选农场。',
        'Missing a matching main farm file or SaveGameInfo.',
      ],
      empty: ['存档为空，无法写入。', 'Empty save.'],
      corrupt: [
        '备份校验失败，已停止写入。请保留备份目录。',
        'Backup verification failed. Keep the library intact.',
      ],
      'in-use': [
        '无法移动存档。请先退出游戏并检查权限。',
        'Close the game and check permissions before replacing the save.',
      ],
      'in-session': ['请先结束本次实况。', 'Finish this review first.'],
      confirm: [
        '请确认已退出游戏并暂停云同步。',
        'Confirm the game is closed and cloud sync is paused.',
      ],
      entry: ['备份已到期或不存在，请刷新。', 'Backup unavailable or expired. Refresh the library.'],
      stale: ['备份列表有更新，请刷新后重试。', 'The library changed. Refresh and try again.'],
      changed: [
        '存档在读取期间有变化。请退出游戏，再刷新。',
        'The save changed during the operation. Close the game, then refresh.',
      ],
      baseline: [
        '原存档在实况之外有修改。请取消本次对比，备份最新进度。',
        'The original save changed outside this review. Cancel and back up the new progress.',
      ],
      recovery: [
        '中断后发现额外修改，已保留现场。请保留备份库和 .slottrail- 临时目录。',
        'Files changed after an interruption. Preserve the library and .slottrail- paths.',
      ],
      permission: ['当前目录没有读写权限。', 'No access to this location.'],
      limit: [
        '超出单个存档的大小、文件数或读取上限。',
        'The size or file count exceeds the supported limit.',
      ],
      label: ['存档名称最多 72 个字符。', 'Use up to 72 characters for the label.'],
      path: ['请填写本机存档的完整路径。', 'Enter a full local save path.'],
      link: [
        '存档里有链接或不安全的文件名，已停止操作。',
        'The save contains a link or an unsupported path.',
      ],
      overlap: [
        '请选择另一个独立位置。存档目录不能与备份库重叠。',
        'Select a separate location. Save and backup folders cannot overlap.',
      ],
      same: ['两个版本内容相同。', 'These versions are identical.'],
      'wrong-copy': [
        '这个文件与对比页的内容不同，请重新选择。',
        'The selected file does not match the comparison.',
      ],
      picker: [
        '系统选择窗口未打开，可直接粘贴完整路径。',
        'File picker unavailable. Paste the full path instead.',
      ],
      launcher: [
        '无法打开启动器。请手动启动游戏，读取当前存档。',
        'Open the game manually and load the current slot.',
      ],
      session: [
        '请用桌面程序窗口中的本机链接重新打开。',
        'Open the private link shown in the desktop console.',
      ],
      offline: [
        '本机连接已断开，请检查 SlotTrail 是否还在运行。',
        'Local service unavailable. Check that SlotTrail is running.',
      ],
      capture: [
        '未获得窗口画面。可以重新选择游戏窗口，或直接在游戏里查看。',
        'No image available. Choose the game window again or inspect the game directly.',
      ],
      phase: ['进度实况状态已变化，请刷新。', 'Review state changed. Refresh to continue.'],
    };
    const tools = {
      $,
      tr,
      esc,
      time,
      button,
      option,
      attr,
      bytes,
      view: () => state,
      name,
      profile,
      entry,
      title,
      show,
      close,
      footer,
      api,
      update,
      render,
      remaining,
      errors,
      notice,
      matchPair,
      inWorker,
      showSteamLog,
      eventName,
      openDesktop,
    };
    const inspect = root.SlotInspector(tools),
      games = root.SlotGames(tools);
    function notice(value = '', bad = false) {
      const el = dialog.open ? $('deskDialogError') : $('deskNotice');
      el.hidden = !value;
      el.classList.toggle('failure', bad);
      el.textContent = value;
    }
    function fail(e) {
      notice(tr(...(errors[e.message] || errors.io)), true);
    }
    async function api(op, body = {}, binary = false) {
      if (!sessionKey) throw new Error('session');
      let res;
      try {
        res = await fetch('/local/' + op, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-SlotTrail': sessionKey },
          body: JSON.stringify({ ...body, revision: state?.revision || '' }),
          credentials: 'omit',
          redirect: 'error',
          referrerPolicy: 'no-referrer',
          cache: 'no-store',
        });
      } catch {
        throw new Error('offline');
      }
      if (res.status === 403) throw new Error('session');
      if (!res.ok) {
        let issue;
        try {
          issue = (await res.json()).error;
        } catch {}
        throw new Error(issue || 'io');
      }
      return binary ? res : res.json();
    }
    async function run(fn, feedback = '') {
      if (pending) return;
      pending = true;
      const body = $('deskDialogBody');
      content.inert = true;
      body.inert = true;
      $('deskClose').disabled = true;
      $('manager').setAttribute('aria-busy', 'true');
      const progressNotice = dialog.open ? $('deskDialogError') : $('deskNotice');
      notice(feedback);
      try {
        await fn();
      } catch (e) {
        fail(e);
      } finally {
        if (progressNotice.textContent === feedback) progressNotice.hidden = true;
        content.inert = false;
        body.inert = false;
        $('deskClose').disabled = false;
        $('manager').setAttribute('aria-busy', 'false');
        pending = false;
      }
    }
    function update(data) {
      const prev = profile()?.id;
      state = data;
      if (prev !== profile()?.id) {
        choiceA = 'live';
        choiceB = '';
        filter = 'all';
        rows = 25;
        appID = '';
        metrics.clear();
      }
      if (loadedSession !== session()?.id) {
        stopStream();
        shots = {};
        loadedSession = session()?.id;
      }
      const v = profile();
      if (v && !session()) {
        if (!entry(choiceA) || inspect.blocked(entry(choiceA))) choiceA = 'live';
        if (
          !entry(choiceB) ||
          inspect.blocked(entry(choiceB)) ||
          choiceB === choiceA ||
          entry(choiceB)?.hash === entry(choiceA)?.hash
        ) {
          choiceB =
            v.entries.find((x) => x.hash !== entry(choiceA)?.hash && !inspect.blocked(x))?.id || '';
        }
      }
    }
    async function refresh() {
      update(await api('status'));
      render();
    }
    function show(title, body, action = '') {
      text('deskDialogTitle', title);
      dialog.dataset.action = action;
      $('deskDialogError').hidden = true;
      $('deskDialogBody').innerHTML = body;
      if (!dialog.open) dialog.showModal();
      dialog.scrollTop = 0;
    }
    function close() {
      if (dialog.open) dialog.close();
      confirmTask = null;
      games.clear();
      dialog.dataset.action = '';
      $('deskDialogBody').replaceChildren();
    }
    $('deskClose').onclick = close;
    dialog.oncancel = (e) => {
      if (pending) e.preventDefault();
      else close();
    };
    function footer(action, label, style = 'solid') {
      return `<div class="deskFoot">${button('close', tr('取消', 'Cancel'), 'subtle')}${button(action, label, 'btn ' + style, 'id="doAction"')}</div>`;
    }

    const pathHint = () => `<div class="knownPaths">
    <div><b>${tr('星露谷物语', 'Stardew Valley')}</b><span>${tr('单个农场目录，含 SaveGameInfo', 'One farm folder with SaveGameInfo')}</span></div>
    <div><b>RimWorld</b><span>${tr('选 .rws 或 .rws.gz 文件', 'Select a .rws or .rws.gz file')}</span></div>
    <div><b>OpenTTD</b><span>${tr('选 save 目录下的 .sav', 'Select a .sav in the save folder')}</span></div>
    <div><b>Minecraft</b><span>${tr('单个世界目录，含 level.dat', 'One world folder with level.dat')}</span></div>
    <div><b>${tr('其他游戏', 'Other games')}</b><span>.sav · .sl2 · .ess · .srm · .rpgsave</span></div></div>`;
    function pathForm(importing) {
      const v = profile();
      return `<div class="deskForm"><div class="line">
    ${!importing || !v.dir ? button('filePath', tr('选择文件', 'Choose file'), 'btn', '', 'file') : ''}
    ${!importing || v.dir ? button('dirPath', tr('选择目录', 'Choose folder'), 'btn', '', 'folder') : ''}
    ${!importing ? button('scan', tr('查找本机存档', 'Find game saves'), 'link') + button('steamAdd', tr('从 Steam 添加', 'Add from Steam'), 'link') : ''}
    </div>
    <div id="foundPaths" hidden></div>
    <label for="slotPath">${importing ? tr('备份来源', 'Source') : tr('游戏正在使用的存档', 'Active game save')}</label>
    <input id="slotPath" maxlength="4096" autocomplete="off" spellcheck="false" placeholder="${tr('粘贴完整路径', 'Paste full local path')}" value="${esc(slotPath)}">
    ${importing ? `<p>${tr('复制到备份库，源文件不变。未使用的导入副本保留 3 天。', 'Imports a copy for 3 days. The source stays untouched.')}</p><label for="slotNote">${tr('备注（选填）', 'Note (optional)')}</label><input id="slotNote" maxlength="72" autocomplete="off">` : `<p>${tr('只添加路径。存档和覆盖需要单独操作。', 'Adding a path leaves your save unchanged.')}</p>`}
    </div>`;
    }
    function pathDialog(importing = false, side = 'B') {
      slotPath = '';
      candidateSlot = side;
      show(
        importing ? tr('导入存档 ', 'Import save ') + side : tr('添加存档', 'Add a save'),
        pathForm(importing) +
          (!importing ? pathHint() : '') +
          footer(importing ? 'import' : 'connect', importing ? tr('导入', 'Import') : tr('添加', 'Add')),
        importing ? 'import' : 'connect'
      );
    }
    function header() {
      const v = profile(),
        play = mode() === 'play';
      const selector = state?.profiles.length
        ? `<select id="profileList" aria-label="${tr('当前游戏存档', 'Current game save')}" ${session() ? 'disabled' : ''}>
     ${games
       .list()
       .map((p, i) =>
         option(
           p.id,
           (p.pinned ? '★ ' : i + 1 + ' · ') + games.gameName(p) + ' / ' + games.slotName(p),
           p.id === v?.id
         )
       )
       .join('')}</select>`
        : '';
      return `<div class="deskHeading"><h1 id="deskTitle">${play ? tr('进度实况', 'Live review') : tr('存档管理', 'Save library')}</h1>
   <div class="line">${selector}${v && !session() ? button('games', tr('游戏管理', 'Games'), 'subtle') : ''}${v && !session() ? button('add', tr('添加存档', 'Add save'), 'btn', '', 'folder') : ''}${state ? button('refresh', tr('刷新', 'Refresh'), 'subtle', '', 'turn') : ''}</div></div>`;
    }
    function onboarding() {
      return `<div class="panel firstSave">
    <section><h2>${tr('添加游戏存档', 'Add a game save')}</h2>
     ${pathForm(false)}
     ${button('connect', tr('添加存档', 'Add save'), 'btn solid', 'id="connectSave"', 'folder')}
    </section>
    <aside><h3>${tr('存档位置', 'Save locations')}</h3>${pathHint()}
    <p>${tr('选择一个存档槽或世界。不要选整个游戏安装目录。', 'Select a single slot or world. Leave the game installation folder untouched.')}</p></aside>
    </div>`;
    }
    function slotDetails() {
      const v = profile(),
        live = state.live;
      return `<article class="panel slotCard">
    <div class="slotInfo">
    <div class="line"><span class="slotDot ${live ? '' : 'missing'}"></span><small>${tr('当前存档', 'Active save')}　/　${esc(v.steam?.name || name(v.game))}${v.game === 'minecraft' ? ' · ' + (v.format === 'java' ? 'Java' : 'Bedrock') : ''}</small></div>
    <h2>${esc(v.alias || v.name)}</h2><code>${esc(v.path)}</code>
    ${live ? `<p class="meta">${esc([time(live.modified), bytes(live.bytes), live.files + tr(' 个文件', ' files')].join(' · '))}</p>` : !state.health && !state.vacant ? `<p class="warnText">${esc(tr(...(errors[state.issue] || errors.missing)))}</p>` : ''}
    ${inspect.brief()}${games.actions()}</div>
    <div class="slotSide">
    <div class="line deskToggle"><span>${tr('备份被覆盖的存档', 'Before overwriting')}</span>
     <div class="switch" role="group" aria-label="${tr('备份模式', 'Backup mode')}">
      ${button('manualMode', tr('手动', 'Manual'), '', 'aria-pressed="' + !v.auto + '" ' + (session() ? 'disabled' : ''))}
      ${button('autoMode', tr('自动', 'Auto'), '', 'aria-pressed="' + v.auto + '" ' + (session() ? 'disabled' : ''))}
     </div></div>
    <p>${v.auto ? tr('覆盖前自动长期备份。实况中未选的版本保留 3 天。', 'Regular overwrites create a permanent backup. Unselected review copies stay for 3 days.') : tr('覆盖时选择是否长期备份。未另存的旧档保留 3 天。', 'Choose at overwrite time. Unarchived copies stay for 3 days.')}</p>
    ${
      v.auto
        ? `<label class="watch"><input type="checkbox" id="gameBackups" ${v.watch ? 'checked' : ''} ${session() || (!v.watch && !live) ? 'disabled' : ''}>
    <span>${tr('游戏保存时也备份', 'Back up in-game saves')}<small>${session() ? tr('实况期间暂停。', 'Paused during live review.') : tr('运行期间跟踪当前槽位，保留最近 5 份。', 'Track the active slot while running. Keep the last 5 copies.')}</small></span></label>`
        : ''
    }
    ${v.watch && state.watchIssue ? `<p class="warnText">${tr('自动备份未完成，稍后重试。', 'Automatic backup pending. Retrying soon. ')}${tr(...(errors[state.watchIssue] || errors.io))}</p>` : ''}
    <div class="line">
    ${button('backup', tr('手动存档', 'Save now'), 'btn solid', !live ? 'disabled' : '', 'save')}
    ${button('toPlay', session() ? tr('继续实况', 'Resume review') : tr('进度实况', 'Live review'), 'btn', '', 'ico-game')}
    </div></div>
    </article>`;
    }
    function remaining(v) {
      if (v.kind === 'game') return tr('最近 5 份', 'Latest 5');
      if (!v.until) return tr('长期', 'Permanent');
      const minutes = Math.max(0, Math.ceil((v.until - Date.now()) / 60000));
      if (!minutes) return tr('到期', 'Expired');
      return minutes >= 60
        ? tr('剩余 ', '') + Math.ceil(minutes / 60) + tr(' 小时', ' h left')
        : tr('剩余 ', '') + minutes + tr(' 分钟', ' min left');
    }
    function historyRow(v) {
      const locked =
        !!session() ||
        (!state.live && !state.raw && !state.vacant) ||
        state.health?.status === 'blocked' ||
        inspect.blocked(v) ||
        v.hash === state.live?.hash;
      return `<div class="historyRow">
     <div><b>${esc(title(v))}</b>${inspect.history(v)}<small>${esc((v.label ? kindName(v) + '　·　' : '') + time(v.created) + '　·　' + bytes(v.bytes))}</small></div>
     <div class="until ${v.until ? 'temporary' : ''}"><span data-until="${v.until}">${esc(remaining(v))}</span><small>${v.until ? esc(time(v.until) + tr(' 到期', ' expires')) : esc(short(v.hash))}</small></div>
     <div class="line rowActions">
      ${v.until || v.kind === 'game' ? button('pin', tr('长期保留', 'Keep'), 'link', attr(v.id)) : ''}
      ${button('inspectCopy', tr('校验', 'Check'), 'link', attr(v.id))}
      ${button('export', tr('导出', 'Export'), 'link', attr(v.id) + (inspect.invalid(v) ? ' disabled' : ''), 'save')}
      ${v.raw || inspect.invalid(v) ? '' : button(state.vacant ? 'recreate' : 'restore', state.vacant ? tr('找回存档', 'Recreate') : v.hash === state.live?.hash ? tr('当前版本', 'Active') : tr('覆盖存档', 'Restore'), 'subtle', attr(v.id) + (locked ? ' disabled' : ''))}
     </div></div>`;
    }
    function library() {
      const v = profile();
      const entries = v.entries.filter(
        (v) =>
          filter === 'all' ||
          (filter === 'temp'
            ? !!v.until
            : filter === 'game'
              ? v.kind === 'game'
              : !v.until && v.kind !== 'game')
      );
      return `${slotDetails()}${inspect.receipt()}
     ${session() ? `<p class="trialNotice">${activeTrial() ? tr('当前存档槽正在试玩。请先结束本轮，恢复原档。', 'A trial is active. End it to restore the original.') : tr('两份实况副本已保存。实况结束后可覆盖存档。', 'Both copies are protected. Finish the review to restore other saves.')}</p>` : ''}
     <div class="historyHead"><h2>${tr('备份记录', 'Backups')} <span>${v.entries.length}</span></h2>
       <div class="line">${v.entries.length ? button('checkAll', tr('校验全部', 'Check all'), 'link') : ''}<select id="historyFilter" aria-label="${tr('筛选备份', 'Filter backups')}">${option('all', tr('全部', 'All'), filter === 'all') + option('temp', tr('3 天内可恢复', 'Temporary'), filter === 'temp') + option('permanent', tr('长期保留', 'Permanent'), filter === 'permanent') + option('game', tr('游戏自动备份', 'In-game backups'), filter === 'game')}</select>
       ${button('importB', tr('导入存档', 'Import save'), 'btn', session() ? 'disabled' : '', 'folder')}</div></div>
     <div class="panel historyList">
       ${entries.length ? entries.slice(0, rows).map(historyRow).join('') : `<div class="emptyHistory">${icon('box')}<b>${tr('暂无备份', 'No backups')}</b><span>${tr('在游戏里保存进度后，点「手动存档」保留一份。', 'Save in the game first, then select Save now.')}</span></div>`}
       ${entries.length > rows ? button('more', tr('显示更多', 'Show more'), 'link') : ''}
     </div>${libraryPath()}`;
    }
    function libraryPath() {
      return `<div class="libraryPath"><code>${esc(state.library)}</code>${button('folder', tr('打开备份库', 'Open library'), 'link', '', 'folder')}</div>`;
    }
    function candidates() {
      const v = profile();
      return [...(state.live ? [entry('live')] : []), ...v.entries.filter((v) => !inspect.blocked(v))];
    }
    function selectEntry(side, current) {
      const options = candidates().map((v, i) =>
        option(
          v.id,
          (v.id === 'live' ? '' : i + ' · ') + title(v) + ' · ' + time(v.modified),
          current === v.id
        )
      );
      return `<select aria-label="${tr('选择版本 ', 'Select version ') + side}" id="source${side}">${option('', tr('选一个存档', 'Choose a save'), !current)}${options.join('')}</select>`;
    }
    function pairCard(side) {
      const q = session(),
        key = side.toLowerCase(),
        id = side === 'A' ? choiceA : choiceB;
      const v = q ? q[key] : entry(id);
      const shot = shots[side];
      const expected = expecting?.[key];
      const match = !expected || v?.primary === expected.digest;
      const active = q?.phase === key;
      return `<article class="panel reviewCard s${side === 'A' ? 0 : 1} ${active ? 'reviewActive' : ''}">
      <div class="line"><span class="letter">${side}</span><b>${esc(q ? title(v) : tr('版本 ', 'Save ') + side)}</b>
      ${q ? `<span class="inGame">${active ? tr('已载入', 'Loaded') : tr('已备份', 'Protected')}</span>` : button('import' + side, tr('导入', 'Import'), 'link', '', 'folder')}</div>
      ${q ? '' : selectEntry(side, id)}
      ${v ? `<div class="saveMetric"><strong id="metric${side}">${esc(metrics.has(v.primary) ? progress(metrics.get(v.primary)) : time(v.modified))}</strong><small>${esc(bytes(v.bytes) + '　·　' + short(v.hash))}</small></div>` : `<div class="saveMetric"><span>${tr('从备份记录中选择，或导入一份存档。', 'Select a backup or import a save.')}</span></div>`}
      ${!match ? `<p class="warnText">${esc(tr('请导入对比页对应的存档　', 'Import the matching copy　') + expected.name)}</p>` : ''}
      ${shot ? `<button class="shot" data-desk="zoom" data-side="${side}" aria-label="${tr('放大截图 ', 'Enlarge screenshot ') + side}"><img alt="${tr('实况截图 ', 'Game screenshot ') + side}" src="${shot}"></button>` : ''}
      </article>`;
    }
    function ready() {
      const a = entry(choiceA),
        b = entry(choiceB);
      return (
        a &&
        b &&
        a.hash !== b.hash &&
        state.live &&
        (!expecting || (a.primary === expecting.a.digest && b.primary === expecting.b.digest))
      );
    }
    function steps(phase) {
      const current = { ready: 1, a: 1, between: 2, b: 2, decision: 3 }[phase] || 0;
      return `<ol class="liveSteps">${[tr('选择存档', 'Select saves'), tr('试玩 A', 'Try A'), tr('试玩 B', 'Try B'), tr('保留版本', 'Keep saves')].map((label, i) => `<li aria-current="${i === current ? 'step' : 'false'}" class="${i < current ? 'complete' : ''}"><span>${i < current ? '✓' : i + 1}</span>${esc(label)}</li>`).join('')}</ol>`;
    }
    function playPanel() {
      const v = profile(),
        q = session();
      if (!v) return onboarding();
      const side = q?.phase === 'ready' ? 'A' : q?.phase === 'between' ? 'B' : '';
      const heading = () =>
        `<div class="line liveSource"><b>${esc(v.name)}</b><code>${esc(v.path)}</code></div>`;
      const chooser = `<div class="livePair">${pairCard('A')}${pairCard('B')}</div>`;
      if (!state.live) {
        return (
          heading() +
          (q ? chooser : '') +
          `<div class="reviewFoot"><p class="warnText">${esc(tr(...(errors[state.issue] || errors.missing)))}</p>
        ${q ? button('preserve', tr('保留全部副本并结束实况', 'Keep all and end review'), 'btn solid') : button('manage', tr('查看备份', 'View backups'), 'btn')}</div>`
        );
      }
      const ref =
        expecting && !q
          ? `<div class="line matchedNote"><span>${tr('已关联对比页。文件夹存档需导入完整目录。', 'Linked to the Compare tab. Use full folders for world saves.')}</span>${button('unlink', tr('取消关联', 'Unlink'), 'link')}</div>`
          : '';
      const actions = [];
      let instructions = '';
      if (!q) {
        instructions = tr(
          'A、B 和当前槽位都会备份。试玩后再选要保留的版本。',
          'Protect both saves and your current slot before trying either one.'
        );
        actions.push(
          button(
            'prepare',
            tr('备份 A 和 B', 'Protect both saves'),
            'btn solid',
            ready() ? '' : 'disabled',
            'save'
          )
        );
      } else if (side) {
        instructions =
          side === 'A'
            ? tr(
                '两份副本已保存。载入 A 后，启动游戏并读取该槽位。',
                'Both saves are protected. Load A, open the game and choose this slot.'
              )
            : tr('已恢复原存档。下一轮载入 B。', 'Original restored. Load B next.');
        actions.push(
          button(
            'trial',
            tr('载入 ', 'Load ') + side,
            'btn solid',
            'data-side="' + side + '"',
            'ico-game'
          )
        );
        if (side === 'A')
          actions.push(button('decide', tr('直接选择保留版本', 'Skip trials'), 'subtle'));
      } else if (q.phase === 'decision') {
        instructions = tr(
          '两轮试玩结束，已恢复原存档。选择正式使用的版本。',
          'Both trials ended. The original is back in place. Choose the save to use.'
        );
        actions.push(button('decide', tr('选择保留版本', 'Choose version'), 'btn solid'));
      }
      if (!activeTrial()) {
        actions.push(
          button(
            'compare',
            v.dir ? tr('对比主文件', 'Compare main files') : tr('查看差异', 'Compare'),
            'subtle',
            q || ready() ? '' : 'disabled'
          )
        );
      }
      const a = q?.a || entry(choiceA),
        b = q?.b || entry(choiceB);
      const folderNote =
        v.dir && !activeTrial()
          ? `<p class="footnote folderNote">${a && b && a.primary === b.primary && a.hash !== b.hash ? tr('主文件相同，目录里的其他文件有差异。', 'Identical primary files. Other contents differ. ') : ''}${tr('进度对比只读主文件。备份、试玩和覆盖会使用整个存档目录。', 'Progress reads the primary file. Backups, trials and restores use the entire save folder.')}</p>`
          : '';
      if (q) actions.push(button('cancel', tr('取消实况', 'Cancel review'), 'link'));
      return (
        heading() +
        steps(q?.phase) +
        ref +
        chooser +
        folderNote +
        (activeTrial() ? gameScreen(q) : '') +
        `<div class="reviewFoot"><p>${esc(instructions)}</p><div class="line">${actions.join('')}</div></div>` +
        (q
          ? ''
          : `<p class="footnote">${tr('游戏需安装在本机。退出游戏，暂停云同步和自动加载后再换档。', 'Install the game locally. Exit it and pause cloud sync and auto-loading before replacing a save.')}</p>`)
      );
    }
    function gameScreen(q) {
      const side = q.phase.toUpperCase(),
        other = profile().game === 'other' && !games.app();
      return `<section class="panel gameScreen">
    <div class="screenHead"><h2>${tr('试玩 ', 'Trial ') + side}</h2><div class="line">
    ${other ? `<input id="steamID" maxlength="2048" aria-label="Steam AppID" placeholder="Steam AppID" value="${esc(appID)}">` : ''}
    ${button('launch', other ? tr('从 Steam 启动', 'Launch via Steam') : tr('启动游戏', 'Launch game'), 'btn', '', 'ico-game')}</div></div>
    <p>${tr('在游戏内载入 ', 'Load ')}<strong>${esc(profile().name)}</strong>${tr('。也可自行启动游戏。', ' in the game. You can also launch manually.')}</p>
    <div class="videoSurface" ${stream ? '' : 'hidden'}><video id="windowFeed" playsinline autoplay muted></video></div>
    ${stream ? `<p id="feedStatus" class="footnote" role="status">${tr('正在等待窗口画面…', 'Waiting for a frame…')}</p>` : ''}
    <div class="screenButtons"><div class="line">
      ${stream ? button('shot', tr('截取画面 ', 'Capture ') + side, 'btn', 'id="shotButton" disabled') : ''}
      ${button('capture', stream ? tr('重选窗口', 'Change window') : tr('选择游戏窗口', 'Select game window'), 'subtle')}
      ${stream ? button('stop', tr('停止共享', 'Stop sharing'), 'link') : ''}
     </div>${button('end', tr('结束本轮并还原', 'End trial and restore'), 'btn solid')}</div>
    <p class="footnote">${tr('画面仅在本页显示，截图保留到本次实况结束。也可直接在游戏窗口查看。', 'Window capture is optional. Frames stay on this page until the review ends.')}</p>
   </section>`;
    }
    function render() {
      if (!mode()) return;
      const headingText =
        mode() === 'play' ? tr('进度实况', 'Live review') : tr('存档管理', 'Save library');
      document.title = 'SlotTrail · ' + headingText;
      content.innerHTML =
        header() +
        (!state
          ? `<div class="panel loading">${tr('正在读取存档库…', 'Opening library…')} ${button('refresh', tr('重试', 'Retry'), 'link')}</div>`
          : !profile()
            ? onboarding()
            : mode() === 'play'
              ? playPanel()
              : library());
      if (stream && $('windowFeed')) attachFeed();
      if (mode() === 'play' && profile()) readSummaries();
    }
    async function fileFor(id, ref) {
      const v = profile();
      if (ref.bytes > 32 * 1024 * 1024 && !v.dir) throw new Error('limit');
      const res = await api('file', { id }, true);
      const file = new File([await res.blob()], v.main, { lastModified: ref.modified });
      const [record] = await inWorker('save', [file]);
      if (record.digest !== ref.primary) throw new Error('changed');
      return { file, record };
    }
    async function readSummaries() {
      const q = session(),
        version = state.revision;
      if (profile()?.game === 'other') return;
      for (const side of ['A', 'B']) {
        const id = q ? side.toLowerCase() : side === 'A' ? choiceA : choiceB;
        const ref = q ? q[id] : entry(id);
        if (!ref || metrics.has(ref.primary)) continue;
        try {
          const { record } = await fileFor(id, ref);
          if (!record.info) continue;
          const value = progress(record);
          if (state.revision !== version || (!q && id !== (side === 'A' ? choiceA : choiceB))) return;
          metrics.set(ref.primary, record);
          if ($('metric' + side)) text('metric' + side, value);
        } catch {
          /* The full backup can still be used when no progress reader applies. */
        }
      }
    }

    function attachFeed() {
      clearTimeout(feedDelay);
      const feed = $('windowFeed'),
        shot = $('shotButton'),
        hint = $('feedStatus');
      const media = stream,
        track = media.getVideoTracks()[0];
      const present = () => stream === media && feed === $('windowFeed') && feed.srcObject === media;
      const warn = () => {
        if (!present() || !shot.disabled) return;
        hint.textContent = tr(
          '还没收到画面。请把游戏切到窗口模式，或点「重选窗口」。',
          'No frame yet. Try windowed mode or select the window again.'
        );
      };
      const ready = () => {
        if (
          !present() ||
          feed.readyState < 2 ||
          !feed.videoWidth ||
          !feed.videoHeight ||
          track.muted ||
          track.readyState !== 'live'
        )
          return;
        clearTimeout(feedDelay);
        shot.disabled = false;
        hint.textContent =
          tr('画面就绪', 'Video ready') + ' · ' + feed.videoWidth + ' × ' + feed.videoHeight;
      };
      track.onmute = () => {
        if (!present()) return;
        shot.disabled = true;
        hint.textContent = tr(
          '窗口共享暂停。请把游戏窗口切回前台。',
          'Capture paused. Bring the game window to the front.'
        );
      };
      track.onunmute = ready;
      feed.onloadeddata = feed.onplaying = feed.onresize = ready;
      feed.srcObject = media;
      feedDelay = setTimeout(warn, 7000);
      feed.play().then(ready).catch(warn);
    }
    function stopStream() {
      clearTimeout(feedDelay);
      const tracks = stream?.getTracks() || [];
      stream = null;
      tracks.forEach((t) => {
        t.onended = t.onmute = t.onunmute = null;
        t.stop();
      });
      if ($('windowFeed')) $('windowFeed').srcObject = null;
    }
    async function capture() {
      const original = session()?.id,
        phase = session()?.phase;
      if (!activeTrial() || !navigator.mediaDevices?.getDisplayMedia) throw new Error('capture');
      let media;
      try {
        media = await navigator.mediaDevices.getDisplayMedia({
          video: { displaySurface: 'window', frameRate: { ideal: 24, max: 30 } },
          audio: false,
          selfBrowserSurface: 'exclude',
          preferCurrentTab: false,
        });
      } catch {
        throw new Error('capture');
      }
      const videoTrack = media.getVideoTracks()[0];
      if (!videoTrack || session()?.id !== original || session()?.phase !== phase || mode() !== 'play') {
        media.getTracks().forEach((t) => t.stop());
        return;
      }
      stopStream();
      stream = media;
      videoTrack.onended = () => {
        if (stream === media) {
          stopStream();
          render();
        }
      };
      render();
    }
    function takeShot() {
      const video = $('windowFeed');
      if (
        !activeTrial() ||
        !stream ||
        $('shotButton')?.disabled ||
        video?.readyState < 2 ||
        !video?.videoWidth ||
        !video.videoHeight
      )
        throw new Error('capture');
      const scale = Math.min(1, 1280 / video.videoWidth, 720 / video.videoHeight);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
      canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
      const side = session().phase.toUpperCase();
      shots[side] = canvas.toDataURL('image/jpeg', 0.92);
      render();
      notice(
        tr('已截取画面 ', 'Captured ') +
          side +
          tr('。再次截图可替换。', '. Capture again to replace it.')
      );
    }
    function noteInput() {
      return `<label for="slotNote">${tr('备注（选填）', 'Note (optional)')}</label><input id="slotNote" maxlength="72" autocomplete="off" placeholder="${tr('例如，进矿洞前', 'For example, before the mines')}">`;
    }
    function locationBox() {
      const v = state.live || state.raw;
      return `<div class="targetBox"><b>${esc(profile().name)}</b><code>${esc(profile().path)}</code>
      ${v ? `<small>${esc(time(v.modified) + ' · ' + bytes(v.bytes) + ' · ' + short(v.hash))}</small>` : ''}</div>`;
    }
    function archiveOption() {
      return profile().auto
        ? `<p>${tr('覆盖前自动长期备份当前存档。', 'The current save will be backed up permanently.')}</p>`
        : `<label class="check"><input id="archive" type="checkbox"><span>${tr('同时长期备份当前存档', 'Keep the previous save permanently')}<small>${tr('不勾选时保留 3 天。', 'Otherwise, it stays available for 3 days.')}</small></span></label>`;
    }
    function consent() {
      return `<label class="check consent"><input id="closedGame" type="checkbox"><span>${tr('已退出游戏并暂停云同步', 'I closed the game and paused cloud sync')}</span></label>`;
    }
    function enableConfirmation() {
      if (!confirmTask || !$('doAction')) return;
      const choice = dialog.querySelector('input[name=keep]:checked')?.value;
      const both = choice === 'both';
      if ($('activeAfter')) $('activeAfter').hidden = !both;
      const which = dialog.querySelector('input[name=activeVersion]:checked')?.value;
      const locked = confirmTask.op === 'finish' && (!choice || (both && !which));
      $('doAction').disabled = !!(locked || ($('closedGame') && !$('closedGame').checked));
    }
    function decision() {
      const q = session();
      if (!q || !['ready', 'decision'].includes(q.phase)) throw new Error('phase');
      const otherOriginal = q.original.hash !== q.a.hash && q.original.hash !== q.b.hash;
      const tile = (side) => {
        const v = q[side.toLowerCase()];
        return `<label class="pickCard s${side === 'A' ? 0 : 1}">
     <span><input name="keep" value="${side}" type="radio"><b>${tr('保留 ', 'Keep ') + side}</b></span>
     ${shots[side] ? `<img alt="${tr('截图 ', 'Screenshot ') + side}" src="${shots[side]}">` : ''}
     <strong>${esc(title(v))}</strong>
     <small>${esc(metrics.has(v.primary) ? progress(metrics.get(v.primary)) : time(v.modified))}</small>
     <small>${esc(bytes(v.bytes) + ' · ' + short(v.hash))}</small></label>`;
      };
      confirmTask = { op: 'finish', id: q.id, expected: state.live?.hash };
      show(
        tr('选择保留的存档', 'Choose saves to keep'),
        `<div class="pickGrid">${tile('A')}${tile('B')}</div>
    <label class="check keepBoth"><input type="radio" name="keep" value="both"><span><b>${tr('两份都留', 'Keep both')}</b><small>${tr('两份长期保留，选一份放进游戏。', 'Keep both permanently and load one into the game.')}</small></span></label>
    <div id="activeAfter" hidden>${tr('游戏里使用', 'In-game save')}
    <label><input name="activeVersion" type="radio" value="A"> A</label><label><input name="activeVersion" type="radio" value="B"> B</label></div>
    <p>${tr('只选一份时，另一份从确认起保留 3 天。已长期备份的存档不受影响。', 'Selecting one keeps the other for 3 days from confirmation. Existing permanent backups are unchanged.')}</p>
    ${profile().entries.some((v) => v.kind === 'played' && v.created >= q.since) ? `<p class="trialSaved">${tr('这里选择的是试玩前的版本。试玩中保存的新进度在「备份记录」里，保留 3 天。', 'This selects the pre-trial versions. New progress from the trials is in Backups for 3 days.')}</p>` : ''}
    ${locationBox()}${otherOriginal ? archiveOption() : ''}${consent()}${footer('confirm', tr('确认选择', 'Confirm selection'))}`,
        'finish'
      );
      enableConfirmation();
    }
    function confirmChange(op, id, side) {
      const q = session();
      let heading,
        description,
        action,
        other = '';
      let write = true;
      if (op === 'restore' || op === 'recreate') {
        const v = entry(id);
        if (!v) throw new Error('entry');
        heading = tr('覆盖存档', 'Restore save');
        description = tr('将以下备份写入当前槽位。', 'Restore this backup to the active slot.');
        action = tr('确认覆盖', 'Restore');
        if (v.method && op === 'restore') {
          heading = tr('确认写回', 'Apply this copy');
          description = inspect.methodName(v.method);
          action = tr('确认写回', 'Apply copy');
        }
        if (op === 'recreate') {
          if (!state.vacant) throw new Error('changed');
          heading = tr('找回存档', 'Recreate missing save');
          description = tr(
            '将这份备份放回原路径。若同名文件已出现，操作会停止。',
            'Recreate the save at its original location. Stop if another file appears there.'
          );
          action = tr('确认找回', 'Recreate');
        }
        if (inspect.limited(v)) {
          description +=
            ' ' +
            tr(
              '格式只能部分校验。请确认游戏、版本和账号一致，写回后在游戏内读档。',
              'Only partial checks are available. Confirm the game, version and account. Load the restored save in the game.'
            );
        }
        other = `<div class="targetBox fromBox"><b>${esc(title(v))}</b><small>${esc(time(v.created) + ' · ' + bytes(v.bytes) + ' · ' + short(v.hash))}</small></div>`;
      } else if (op === 'trial') {
        heading = tr('载入存档 ', 'Load save ') + side;
        description = tr(
          '临时替换下方存档。试玩结束时会恢复原存档，试玩期间的新进度另存 3 天。',
          'Temporarily replace this slot. Ending the trial restores the original and saves any new progress separately for 3 days.'
        );
        action = tr('载入 ', 'Load ') + side;
      } else if (op === 'end') {
        heading = tr('结束试玩 ', 'End trial ') + q.phase.toUpperCase();
        description = tr(
          '还原下方存档。试玩中保存的新进度会单独备份 3 天。',
          'Restore the original. Changes saved during this trial are kept separately for 3 days.'
        );
        action = tr('恢复原存档', 'Restore original');
      } else if (op === 'preserve') {
        if (state.live) throw new Error('changed');
        heading = tr('保留全部副本', 'Keep all copies');
        description = tr(
          '实况前的存档和 A、B 都会长期保留。游戏目录不变。存档缺失时，可在备份记录里点「找回存档」。',
          'Keep the original and both candidates permanently. Leave the game folder untouched. Use Recreate in Backups if the slot is missing.'
        );
        action = tr('保留并结束', 'Keep and end');
        write = false;
      } else if (op === 'cancel') {
        write = activeTrial();
        heading = tr('取消实况', 'Cancel review');
        description =
          (write
            ? tr(
                '恢复原存档。试玩中的新进度另存 3 天。',
                'Restore the original. New progress stays available for 3 days. '
              )
            : tr('当前存档不变。', 'The current slot stays unchanged. ')) +
          tr('两份实况副本保留 3 天。', 'Both review copies stay available for 3 days.');
        action = tr('结束实况', 'End review');
      } else throw new Error('request');
      if (op !== 'recreate' && write && !state.live && !(op === 'restore' && state.raw))
        throw new Error(state.issue || 'missing');
      confirmTask = {
        op,
        id: op === 'restore' || op === 'recreate' ? id : q.id,
        expected: state.live?.hash || (op === 'restore' ? state.raw?.hash : undefined),
        side,
      };
      show(
        heading,
        `<p>${esc(description)}</p>${other}${locationBox()}${op === 'restore' ? (state.raw || entry(id)?.method ? `<p>${tr('先长期备份原件，再写回并核对文件指纹。', 'Keep the original permanently, restore the copy and verify its fingerprint.')}</p>` : archiveOption()) : ''}${write ? consent() : ''}${footer('confirm', action)}`,
        op
      );
      enableConfirmation();
    }
    async function applyChange() {
      if (!confirmTask || $('doAction').disabled) return;
      const { op, ...payload } = confirmTask;
      if ($('closedGame') && !$('closedGame').checked) throw new Error('confirm');
      payload.confirmed = true;
      payload.archive = !!$('archive')?.checked;
      if (op === 'finish') {
        const keep = dialog.querySelector('input[name=keep]:checked')?.value;
        payload.both = keep === 'both';
        payload.side = payload.both
          ? dialog.querySelector('input[name=activeVersion]:checked')?.value
          : keep;
        if (!['A', 'B'].includes(payload.side)) throw new Error('phase');
      }
      const view = await api(op, payload);
      close();
      update(view);
      if (op === 'finish' || op === 'cancel' || op === 'preserve') {
        filter = 'all';
        rows = 25;
        expecting = null;
        choiceA = 'live';
        choiceB = '';
        update(view);
        openDesktop('library');
        if (op === 'finish')
          notice(
            payload.both
              ? tr('已长期保留两份，游戏使用 ', 'Kept both. Active save: ') + payload.side
              : tr('已保留 ', 'Kept ') +
                  payload.side +
                  tr('。另一份可在 3 天内恢复。', '. You can restore the other version for 3 days.')
          );
        else if (op === 'preserve')
          notice(tr('已长期保留实况前存档和 A、B。', 'Kept the original, A and B permanently.'));
        else notice(tr('实况已结束，副本保留 3 天。', 'Review ended. Copies kept for 3 days.'));
      } else {
        render();
        if (op === 'end' && session().phase === 'decision') decision();
        else if (
          op === 'end' &&
          profile().entries.some((v) => v.kind === 'played' && v.created >= session().since)
        )
          notice(
            tr(
              '已恢复原存档。试玩 A 的新进度另存 3 天。',
              'Original restored. New progress from trial A is kept for 3 days.'
            )
          );
        else if (op === 'recreate') notice(tr('已找回存档。', 'Missing save recreated.'));
        else if (op === 'restore')
          notice(
            tr(
              '已覆盖游戏存档，原版本见备份记录。',
              'Save restored. The previous version is in Backups.'
            )
          );
        else notice();
      }
    }

    async function exportSave(id) {
      const v = entry(id);
      if (!v) throw new Error('entry');
      const filename = 'SlotTrail-' + id.slice(0, 12) + '.zip';
      let dest;
      if (v.bytes >= 128 * 1024 * 1024 && window.showSaveFilePicker) {
        try {
          dest = await window.showSaveFilePicker({
            suggestedName: filename,
            types: [{ description: 'ZIP', accept: { 'application/zip': ['.zip'] } }],
          });
        } catch (e) {
          if (e.name === 'AbortError') return;
          throw e;
        }
      }
      if (!dest && v.bytes > 512 * 1024 * 1024) throw new Error('large-export');
      const response = await api('export', { id }, true);
      if (dest) {
        const out = await dest.createWritable();
        await response.body.pipeTo(out);
      } else {
        const url = URL.createObjectURL(await response.blob());
        const link = document.createElement('a');
        link.download = filename;
        link.href = url;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
      }
      notice(tr('已导出 ', 'Exported ') + filename);
    }
    function matchPair() {
      if (!expecting || !profile()) return;
      const match = (key) => candidates().find((v) => v.primary === expecting[key].digest)?.id || '';
      choiceA = match('a');
      choiceB = match('b');
    }
    function linkPair(row) {
      if (!row?.a || !row?.b || pending) return;
      if (!session()) {
        expecting = {
          a: { name: row.a.name, digest: row.a.digest },
          b: { name: row.b.name, digest: row.b.digest },
        };
        matchPair();
      }
      move('play');
    }
    function move(page) {
      if (pending) return;
      notice();
      if (page !== 'play') stopStream();
      openDesktop(page);
      if (page === 'play' && state.live && session()?.phase === 'decision') decision();
    }
    async function compare() {
      const q = session();
      const copies = await Promise.all(
        ['a', 'b'].map((key) => {
          const id = q ? key : key === 'a' ? choiceA : choiceB;
          return fileFor(id, q ? q[key] : entry(id));
        })
      );
      await showManagedFiles(copies.map((x) => x.file));
    }
    function pathValue() {
      const path = $('slotPath').value.trim();
      return /^".*"$/.test(path) ? path.slice(1, -1) : path;
    }
    async function connect(importing) {
      const path = pathValue();
      if (!path) throw new Error('path');
      if (importing) {
        const primary = expecting?.[candidateSlot.toLowerCase()]?.digest || '';
        const data = await api('import', { path, primary, label: $('slotNote').value });
        update(data);
        if (candidateSlot === 'A') choiceA = data.created;
        else choiceB = data.created;
        filter = 'all';
        rows = 25;
      } else {
        update(await api('connect', { path }));
        matchPair();
      }
      slotPath = '';
      close();
      render();
      notice(
        importing
          ? tr('存档已导入。原文件不变。', 'Save imported. Source unchanged.')
          : tr('已添加存档。', 'Save added.')
      );
    }
    async function reloadBefore(op, id, side) {
      const initialID = profile().id,
        review = session()?.id,
        phase = session()?.phase;
      stopStream();
      await refresh();
      if (initialID !== profile()?.id || review !== session()?.id || phase !== session()?.phase)
        throw new Error('stale');
      if (op === 'backup') {
        if (!state.live) throw new Error(state.issue || 'missing');
        show(
          tr('手动存档', 'Save now'),
          `<p>${tr('请先在游戏里保存进度。这里会长期备份磁盘上的存档。', 'Save in the game first. This keeps a permanent copy of the save on disk.')}</p>
     ${locationBox()}<div class="deskForm">${noteInput()}</div>${footer('save', tr('保存备份', 'Back up'))}`,
          'backup'
        );
        $('slotNote').focus();
      } else if (op === 'decide') decision();
      else {
        if (op === 'restore' || op === 'recreate') {
          const d = await inspect.check(id);
          if (!inspect.usable(d)) return inspect.present(d);
          if (inspect.blocked(entry(id))) throw new Error('changed');
        }
        confirmChange(op, id, side);
      }
    }
    const checking = () => tr('正在核对存档…', 'Checking saves…');
    const storing = () => tr('正在保存并校验副本…', 'Saving and verifying copies…');
    function action(el) {
      if (pending || el.disabled) return;
      const { desk: op, id, side } = el.dataset;
      notice();
      switch (op) {
        case 'games':
        case 'gameEdit':
        case 'switchGame':
        case 'saveGameSettings':
        case 'steamAdd':
        case 'steamBind':
        case 'chooseRoot':
        case 'scanSteam':
        case 'selectSteam':
        case 'steamFind':
        case 'connectSteam':
        case 'steamFile':
        case 'steamDir':
        case 'saveSteam':
        case 'steamRead':
        case 'showSteamLog':
        case 'steamPage':
        case 'saveFolder':
        case 'playGame':
          return run(
            () => games.action(op, id),
            ['steamRead', 'scanSteam', 'steamFind'].includes(op)
              ? tr('正在读取 Steam 本机记录…', 'Reading local Steam files…')
              : ''
          );
        case 'checkAll':
          return run(inspect.checkAll);
        case 'repairBackup':
        case 'rebuildFrom':
          return run(() => inspect.rebuild(id, op === 'rebuildFrom'), checking());
        case 'chooseReplica':
          return run(inspect.chooseReplica);
        case 'inspectLive':
        case 'inspectCopy':
          return run(async () => inspect.present(await inspect.check(id || 'live')), checking());
        case 'repair':
          return run(
            async () => {
              filter = 'all';
              rows = 25;
              await inspect.repair();
            },
            tr('正在检查可用的修复方式…', 'Checking recovery options…')
          );
        case 'applyCopy':
        case 'undoRestore':
          return run(() => reloadBefore(state.vacant ? 'recreate' : 'restore', id), checking());
        case 'exportOriginal':
          return run(() => exportSave(id), tr('正在导出原件…', 'Exporting original…'));
        case 'close':
          close();
          break;
        case 'add':
          pathDialog();
          break;
        case 'importA':
        case 'importB':
          pathDialog(true, op.slice(-1));
          break;
        case 'unlink':
          expecting = null;
          render();
          break;
        case 'manage':
          move('library');
          break;
        case 'toPlay':
          move('play');
          break;
        case 'more':
          rows += 25;
          render();
          break;
        case 'zoom':
          if (shots[side])
            show(
              tr('实况截图 ', 'Screenshot ') + side,
              `<img class="enlarged" alt="${side}" src="${shots[side]}">`,
              'zoom'
            );
          break;
        case 'stop':
          stopStream();
          render();
          break;
        case 'refresh':
          return run(refresh, checking());
        case 'compare':
          return run(compare, checking());
        case 'capture':
          return run(capture);
        case 'shot':
          return run(takeShot);
        case 'export':
          return run(() => exportSave(id), tr('正在导出…', 'Exporting…'));
        case 'folder':
          return run(() => api('folder'));
        case 'launch':
          return run(async () => {
            if (profile().game === 'other' && !games.app() && !appID) throw new Error('appid');
            await api('launch', { id: session().id, confirmed: true, appID });
            notice(
              tr(
                '已请求启动。打开游戏后请选择当前槽位。',
                'Launch requested. Select the active slot in the game.'
              )
            );
          });
        case 'manualMode':
        case 'autoMode':
          return run(async () => {
            update(await api('auto', { auto: op === 'autoMode' }));
            render();
          });
        case 'pin':
          return run(async () => {
            update(await api('pin', { id }));
            render();
            notice(tr('已设为长期保留。', 'Kept permanently.'));
          });
        case 'filePath':
        case 'dirPath':
          return run(
            async () => {
              const item = await api('choose', { directory: op === 'dirPath' });
              if (item.path) $('slotPath').value = slotPath = item.path;
            },
            tr('请选择存档…', 'Select a save…')
          );
        case 'scan':
          return run(
            async () => {
              const options = await api('discover');
              const result = $('foundPaths');
              result.hidden = false;
              result.innerHTML = options.length
                ? `<select id="foundSlot" aria-label="${tr('找到的存档', 'Discovered saves')}">${option('', tr('选择存档', 'Choose save'))}${options.map((p) => option(p.path, name(p.game) + ' · ' + p.path)).join('')}</select>`
                : `<p>${tr('默认目录里没有找到存档。可以手动选择。', 'No saves found at the default locations. Choose one manually.')}</p>`;
            },
            tr('正在查找…', 'Searching…')
          );
        case 'connect':
        case 'import':
          return run(() => connect(op === 'import'), op === 'import' ? storing() : checking());
        case 'save':
          return run(async () => {
            update(await api('save', { expected: state.live.hash, label: $('slotNote').value }));
            filter = 'all';
            rows = 25;
            close();
            render();
            notice(tr('备份已保存。', 'Backup saved.'));
          }, storing());
        case 'prepare':
          return run(async () => {
            if (!ready()) throw new Error('entry');
            update(await api('prepare', { expected: state.live.hash, a: choiceA, b: choiceB }));
            expecting = null;
            render();
          }, storing());
        case 'backup':
        case 'trial':
        case 'end':
        case 'recreate':
        case 'preserve':
        case 'restore':
        case 'cancel':
        case 'decide':
          return run(() => reloadBefore(op, id, side), checking());
        case 'confirm':
          return run(applyChange, storing());
      }
    }
    function onChange(e) {
      if (pending) return;
      const { id, value } = e.target;
      if (dialog.open) enableConfirmation();
      if (id === 'foundSlot' && value) $('slotPath').value = slotPath = value;
      if (id === 'gameBackups') {
        const auto = e.target.checked;
        return run(
          async () => {
            try {
              update(await api('watch', { auto, expected: state.live?.hash }));
              filter = 'all';
            } finally {
              render();
            }
          },
          auto ? storing() : ''
        );
      }
      if (id === 'profileList')
        return run(async () => {
          try {
            update(await api('switch', { id: value }));
          } catch (e) {
            render();
            throw e;
          }
          matchPair();
          render();
        }, checking());
      if (id === 'historyFilter') {
        filter = value;
        rows = 25;
        render();
      }
      if (id === 'sourceA' || id === 'sourceB') {
        if (id === 'sourceA') choiceA = value;
        else choiceB = value;
        render();
        notice();
        if (entry(choiceA) && entry(choiceA).hash === entry(choiceB)?.hash) fail(new Error('same'));
      }
    }
    for (const parent of [content, $('deskDialogBody')]) {
      parent.addEventListener('click', (e) => {
        const target = e.target.closest('[data-desk]');
        if (target && parent.contains(target)) action(target);
      });
      parent.addEventListener('change', onChange);
      parent.addEventListener('input', (e) => {
        games.input(e.target);
        if (e.target.id === 'steamID') appID = e.target.value.trim();
        if (e.target.id === 'slotPath') slotPath = e.target.value;
      });
      parent.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && ['slotNote', 'slotPath'].includes(e.target.id) && !e.isComposing) {
          e.preventDefault();
          const key = dialog.open ? 'doAction' : 'connectSave';
          $(key)?.click();
        }
      });
    }
    $('libraryTab').onclick = () => move('library');
    $('playTab').onclick = () => move('play');
    root.addEventListener('pagehide', () => {
      stopStream();
      shots = {};
      for (const img of document.querySelectorAll('#manager .shot img,#deskDialog img'))
        img.removeAttribute('src');
    });
    root.addEventListener('pageshow', (event) => {
      if (!event.persisted || !mode()) return;
      close();
      run(async () => {
        await refresh();
        if (state.live && mode() === 'play' && session()?.phase === 'decision') decision();
      });
    });
    function start() {
      openDesktop('library');
      run(
        async () => {
          await refresh();
          if (session()) {
            openDesktop('play');
            if (state.live && session().phase === 'decision') decision();
          }
        },
        tr('正在读取存档库…', 'Reading save library…')
      );
      let checkingChanges = false;
      setInterval(async () => {
        if (
          checkingChanges ||
          pending ||
          dialog.open ||
          mode() !== 'library' ||
          !profile()?.watch ||
          session() ||
          document.hidden
        )
          return;
        checkingChanges = true;
        const revision = state.revision;
        try {
          const next = await api('changes');
          if (
            !pending &&
            !dialog.open &&
            mode() === 'library' &&
            state.revision === revision &&
            (next.revision !== revision || next.watchIssue !== state.watchIssue)
          )
            await run(refresh);
        } catch (e) {
          if (!pending && !dialog.open && mode() === 'library') fail(e);
        } finally {
          checkingChanges = false;
        }
      }, 4000);
      setInterval(() => {
        if (pending || dialog.open || !mode() || stream || !profile() || document.hidden) return;
        const temporary = profile().entries.filter((v) => v.until);
        if (temporary.some((v) => v.until <= Date.now())) return run(refresh);
        if (mode() === 'library')
          for (const el of content.querySelectorAll('[data-until]:not([data-until="0"])')) {
            el.textContent = remaining({ until: Number(el.dataset.until) });
          }
      }, 60000);
    }
    return { start, render, stopStream, linkPair };
  };
})(globalThis);
