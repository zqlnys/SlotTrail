/* All values originating in a save or a log are inserted as text. */
(function (root) {
  'use strict';
  const labels = {
    days: ['游戏日期', 'Game date'],
    ticks: ['世界刻', 'World ticks'],
    playedMs: ['游玩时长', 'Play time'],
    money: ['钱包余额', 'Wallet'],
    totalMoneyEarned: ['累计收入', 'Lifetime earnings'],
    farmingLevel: ['耕种等级', 'Farming'],
    miningLevel: ['采矿等级', 'Mining'],
    foragingLevel: ['采集等级', 'Foraging'],
    fishingLevel: ['钓鱼等级', 'Fishing'],
    combatLevel: ['战斗等级', 'Combat'],
    houseUpgradeLevel: ['住宅等级', 'House upgrade'],
    deepestMineLevel: ['矿井最深层', 'Deepest mine floor'],
    maxStamina: ['体力上限', 'Max energy'],
    maxHealth: ['生命上限', 'Max health'],
    cooking: ['烹饪配方', 'Cooking recipe'],
    crafting: ['制作配方', 'Crafting recipe'],
    achievements: ['成就编号', 'Achievement ID'],
    friendship: ['好感度', 'Friendship'],
    research: ['研究点数', 'Research points'],
    XpLevel: ['经验等级', 'XP level'],
    XpTotal: ['经验总量', 'Total XP'],
    Health: ['当前生命', 'Health'],
    foodLevel: ['饱食度', 'Food'],
    Score: ['分数', 'Score'],
  };
  root.SlotPreview = ({
    S,
    $,
    esc,
    tr,
    sep,
    time,
    progress,
    eventName,
    sessions,
    goLog,
    busySet,
    buildRescue,
    isBusy,
  }) => {
    let active,
      displayed,
      keep = 'B',
      selectedBackup = null,
      options = [],
      shown = { losses: 6, gains: 6 },
      generation = 0;
    const put = (id, v) => {
      $(id).textContent = v;
    };
    function fmt(k, n) {
      if (k === 'playedMs') {
        if (n < 60000) return sep(n) + tr(' 毫秒', ' ms');
        if (n < 3600000) return sep(Math.round(n / 6000) / 10) + tr(' 分钟', ' min');
        return sep(Math.round(n / 36000) / 100) + tr(' 小时', ' h');
      }
      return sep(n);
    }
    function unit(k) {
      return (
        {
          days: tr(' 天', ' d'),
          ticks: tr(' 刻', ' ticks'),
          money: ' G',
          totalMoneyEarned: ' G',
          friendship: tr(' 点', ' pts'),
        }[k] || ''
      );
    }
    function changeLine(c, p) {
      const label = tr(...labels[c.key]) + (c.entry ? ' · ' + c.entry : '');
      const from = p.keep === 'B' ? displayed.a : displayed.b,
        to = p.keep === 'B' ? displayed.b : displayed.a;
      let values = fmt(c.key, c.from) + ' → ' + fmt(c.key, c.to);
      if (c.key === 'days') values = progress(from) + ' → ' + progress(to);
      if (c.membership) values = tr('仅存在于 ', 'Only in ') + (c.delta > 0 ? p.keep : p.replace);
      const delta = c.membership
        ? c.delta > 0
          ? tr('新增', 'Added')
          : tr('缺少', 'Absent')
        : (c.delta > 0 ? '+' : '−') + fmt(c.key, Math.abs(c.delta)) + unit(c.key);
      return (
        '<li><div><b>' +
        esc(label) +
        '</b><small>' +
        esc(values) +
        '</small></div><strong>' +
        esc(delta) +
        '</strong></li>'
      );
    }
    function column(p, side) {
      const list = p[side],
        lose = side === 'losses',
        limit = shown[side];
      return (
        '<div class="impactBox ' +
        side +
        '"><h3>' +
        (lose ? tr('会减少或缺少', 'Lower or missing') : tr('会增加或获得', 'Higher or new')) +
        '<span>' +
        list.length +
        '</span></h3>' +
        (list.length
          ? '<ul>' +
            list
              .slice(0, limit)
              .map((c) => changeLine(c, p))
              .join('') +
            '</ul>'
          : '<p class="footnote">' + tr('已读字段里未发现。', 'None in the fields read.') + '</p>') +
        (limit < list.length
          ? '<button class="link" data-expand="' +
            side +
            '">' +
            tr('再看 ', 'Show ') +
            Math.min(40, list.length - limit) +
            tr(' 项', ' more') +
            '</button>'
          : '') +
        '</div>'
      );
    }
    function renderStory() {
      const pair = displayed;
      $('impact').hidden = !pair?.a || !pair?.b;
      if ($('impact').hidden) return;
      const p = S.preview(pair, keep);
      const header = tr(
        '假如用 ' + keep + ' 覆盖 ' + p.replace,
        'If ' + keep + ' replaces ' + p.replace
      );
      put('impactCaption', tr('只做模拟，不改动存档。', 'Preview only. Your files stay untouched.'));
      for (const side of ['A', 'B'])
        $('keep' + side).setAttribute('aria-pressed', String(side === keep));
      const ready = p.state === 'ready';
      $('keepA').parentElement.hidden = !ready;
      let story;
      const reasons = {
        'different-game': tr('游戏不同，不能比较进度。', 'These saves are from different games.'),
        'different-world': tr(
          '世界标识不同，暂停预演。',
          'Different world identifiers. Preview withheld.'
        ),
        equal: tr('两个文件的大小和 SHA-256 相同。', 'File sizes and SHA-256 match.'),
        generic: tr(
          '文件内容不同，暂时读不出游戏内字段。',
          'Contents differ. No compatible progress fields found.'
        ),
      };
      if (ready) {
        const result =
          p.losses.length + p.gains.length === 0
            ? tr(
                '可比字段一致，文件仍有其他差异。',
                'Compared fields match. Other file contents differ.'
              )
            : p.mixed
              ? tr(
                  '两边都有独有进度，建议两份都留。',
                  'Each copy has progress the other lacks. Keep both.'
                )
              : p.losses.length
                ? tr(
                    '有 ' + p.losses.length + ' 项数值减少或记录缺失。',
                    p.losses.length + ' fields decrease or disappear.'
                  )
                : tr(
                    '已读字段没有减少，仍建议先备份。',
                    'No decrease found in the fields read. Back up before replacing.'
                  );
        story = '<b>' + esc(header) + '</b><span>' + esc(result) + '</span>';
      } else story = '<span>' + esc(reasons[p.state] || '') + '</span>';
      $('impactStory').innerHTML = story;
      $('impactStory').classList.toggle('mixed', p.mixed);
      $('impactColumns').hidden = !ready;
      $('impactColumns').innerHTML = ready ? column(p, 'losses') + column(p, 'gains') : '';
      const notes = [];
      if (ready) {
        if (p.confidence === 'unknown')
          notes.push(
            tr(
              '缺少世界标识，请先核对是不是同一局。',
              'World ID unavailable. Confirm this is the same playthrough.'
            )
          );
        if (p.confidence === 'shared-seed')
          notes.push(
            tr('种子相同仍可能是不同世界。', 'Identical seeds can belong to different worlds.')
          );
        if (p.unavailable)
          notes.push(
            tr(
              '跳过 ' + p.unavailable + ' 项缺失数据。',
              'Skipped ' + p.unavailable + ' incomplete fields.'
            )
          );
        if ([...p.losses, ...p.gains].some((c) => c.volatile))
          notes.push(
            tr(
              '余额、好感度或角色状态会随游玩变化。',
              'Resources, friendship and player stats can fluctuate.'
            )
          );
        notes.push(
          tr(
            '仅比较已识别的字段，不合并存档。',
            'Only identified fields are compared. No files are merged.'
          )
        );
      }
      put('impactLimits', notes.join(' '));
      $('impactLimits').hidden = !notes.length;
      put(
        'rescueNote',
        sessions.demo
          ? tr('示例压缩包含两份模拟文件。', 'The sample ZIP contains synthetic files.')
          : tr(
              'ZIP 只含当前两份原文件和校验清单，含私人数据。完整备份还需另存游戏目录。',
              'Private ZIP of the selected pair plus checksums. Back up the rest of the game folder separately.'
            )
      );
    }
    function evidence() {
      const pair = active;
      $('proof').hidden =
        !!selectedBackup ||
        (!pair?.a && !pair?.b) ||
        (!pair?.a?.info?.app &&
          !pair?.b?.info?.app &&
          (pair?.a?.info || pair?.b?.info) &&
          !sessions.caches.some(Boolean));
      if ($('proof').hidden) {
        $('evidence').replaceChildren();
        return;
      }
      $('evidence').innerHTML = [0, 1]
        .map((i) => {
          const file = i ? pair.b : pair.a,
            side = i ? 'B' : 'A';
          const cache = sessions.caches[i],
            match = S.cache.match(cache, pair, i),
            log = S.cache.logEvidence(sessions.logs[i], file);
          const keys = {
            missing: !file
              ? tr('未选择文件', 'No file selected')
              : cache
                ? tr('没有找到同名记录', 'No matching entry')
                : tr('未导入缓存', 'No cache loaded'),
            'no-hash': tr('条目缺少可用摘要', 'No usable cache digest'),
            'other-app': tr('AppID 与存档不一致', 'AppID does not match'),
            ambiguous: tr('同名路径不唯一，无法确认', 'Ambiguous filename'),
          };
          const hit =
            match.who === 'AB'
              ? tr('与 A、B 都一致', 'Matches A and B')
              : match.who === 'neither'
                ? tr('与已选文件均不符', 'No matching copy')
                : tr('与副本 ' + match.who + ' 内容一致', 'Matches copy ' + match.who);
          const summary = match.status === 'matched' ? hit : keys[match.status];
          const detail = [];
          if (match.via === 'basename') detail.push(tr('按唯一文件名关联', 'Unique basename match'));
          if (match.time) detail.push(tr('记录时间 ', 'Recorded ') + time(match.time));
          const logName =
            log.status === 'events'
              ? eventName(log.kind) + ' · L' + log.line
              : log.status === 'ambiguous'
                ? tr('日志里有多条同名路径', 'Ambiguous log paths')
                : sessions.logs[i]
                  ? tr('未找到这个文件的回执', 'No receipt for this file')
                  : tr('未导入日志', 'No log selected');
          const history =
            log.recent?.length > 1
              ? '<details><summary>' +
                tr('最近的文件事件', 'Recent file events') +
                '</summary>' +
                log.recent
                  .map(
                    (ev) =>
                      '<p>' + esc(ev.stamp) + ' · ' + esc(eventName(ev.kind)) + ' · L' + ev.line + '</p>'
                  )
                  .join('') +
                '</details>'
              : '';
          return (
            '<article class="proofSide s' +
            i +
            '"><div class="impactHead"><b>' +
            tr('设备 ', 'Device ') +
            side +
            '</b><button class="link" data-input="cache" data-side="' +
            i +
            '">' +
            (cache ? tr('替换缓存', 'Replace VDF') : tr('导入缓存', 'Import VDF')) +
            '</button></div>' +
            '<p>' +
            tr('缓存', 'Cache') +
            '　<strong>' +
            esc(summary) +
            '</strong></p>' +
            '<p>' +
            tr('日志', 'Log') +
            '　<strong class="' +
            (log.risk ? 'risk' : '') +
            '">' +
            esc(logName) +
            '</strong></p>' +
            (detail.length ? '<p class="mini">' + esc(detail.join(' · ')) + '</p>' : '') +
            history +
            '</article>'
          );
        })
        .join('');
    }
    function chooseBackup() {
      const v = $('backupChoice').value;
      selectedBackup = v === '' ? null : options[Number(v)];
      displayed = active;
      if (selectedBackup) {
        const { current: a, backup: b } = selectedBackup;
        displayed = { a, b, ...S.compare(a, b) };
        put(
          'backupNote',
          tr(
            '下方单独预演同目录文件。A 为当前存档，B 为备份。',
            'The preview below uses A for the current file and B for its local backup.'
          ) +
            ' ' +
            progress(a) +
            ' → ' +
            progress(b)
        );
      } else
        put(
          'backupNote',
          tr(
            '选择 _old、.old 或 .bak 对应文件即可单独预演。',
            'Choose a matching _old, .old or .bak for a separate preview.'
          )
        );
      shown = { losses: 6, gains: 6 };
      generation++;
      renderStory();
      evidence();
    }
    function show(pair) {
      if (active !== pair) {
        keep = 'B';
        selectedBackup = null;
      }
      active = pair;
      options = sessions.saves.flatMap((files, i) => S.backups(files).map((item) => ({ ...item, i })));
      const previous = selectedBackup
        ? options.findIndex(
            (x) => x.current === selectedBackup.current && x.backup === selectedBackup.backup
          )
        : -1;
      $('recovery').hidden = !options.length;
      $('backupChoice').replaceChildren(new Option(tr('按上方选择比较', 'Use the pair above'), ''));
      options.forEach((entry, i) =>
        $('backupChoice').add(new Option((entry.i ? 'B' : 'A') + ' · ' + entry.backup.name, String(i)))
      );
      if (previous >= 0) $('backupChoice').value = String(previous);
      chooseBackup();
    }
    $('backupChoice').onchange = () => {
      keep = 'A';
      chooseBackup();
    };
    for (const side of ['A', 'B'])
      $('keep' + side).onclick = () => {
        if (isBusy()) return;
        keep = side;
        shown = { losses: 6, gains: 6 };
        renderStory();
      };
    $('impactColumns').onclick = (event) => {
      const key = event.target.closest('[data-expand]')?.dataset.expand;
      if (key && Object.hasOwn(shown, key)) {
        shown[key] += 40;
        renderStory();
      }
    };
    $('trace').onclick = goLog;
    $('rescue').onclick = async () => {
      if (isBusy() || !displayed?.a || !displayed?.b) return;
      const seq = generation,
        pair = displayed;
      busySet(true);
      $('rescue').disabled = true;
      put('rescueNote', tr('正在本机校验两份原文件…', 'Checking both files locally…'));
      try {
        const blob = await buildRescue(
          [pair.a, pair.b].map((info) => {
            const i = sessions.saves.findIndex((list) => list.includes(info));
            const file = sessions.files[i]?.[sessions.saves[i]?.indexOf(info)];
            return { file, name: info.name, digest: info.digest };
          })
        );
        if (seq !== generation) return;
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = sessions.demo
          ? 'SlotTrail-example.zip'
          : 'SlotTrail-' + new Date().toISOString().replace(/[:.]/g, '-') + '.zip';
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 30000);
        put(
          'rescueNote',
          tr('已生成 ZIP。请保存到不会同步覆盖的目录。', 'ZIP created. Save it outside synced folders.')
        );
      } catch (e) {
        put(
          'rescueNote',
          e.message === 'rescue-changed'
            ? tr('文件已变化，请重新导入再备份。', 'File changed. Import it again before backup.')
            : tr('无法读取原文件，请重新选择。', 'Could not read both files. Select them again.')
        );
      } finally {
        busySet(false);
        $('rescue').disabled = false;
      }
    };
    return { show };
  };
})(globalThis);
