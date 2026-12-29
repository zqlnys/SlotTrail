/* Save checks and recovery receipts. File integrity, structure checks and
 * a successful in-game load are intentionally separate claims. */
(function (root) {
  'use strict';
  root.SlotInspector = ({
    tr,
    esc,
    time,
    button,
    attr,
    bytes,
    view,
    $,
    entry,
    title,
    show,
    close,
    api,
    update,
    render,
    remaining,
    errors,
  }) => {
    const words = (map, id, fallback = '') =>
      Object.hasOwn(map, id) && Array.isArray(map[id]) ? tr(...map[id]) : fallback;
    const status = {
      ok: ['结构校验通过', 'Structure checks passed'],
      partial: ['部分校验', 'Limited checks'],
      bad: ['存档异常', 'Save has issues'],
      blocked: ['无法校验', 'Check unavailable'],
      missing: ['原档缺失', 'Save missing'],
    };
    const reason = {
      'bedrock-header': [
        '可以读取 NBT 正文，但游戏目录中的 level.dat 缺少 8 字节文件头。',
        'Readable NBT payload without the 8-byte Bedrock level.dat header.',
      ],
      'xz-tail': [
        'XZ 索引完整，文件末尾缺少校验信息。',
        'The XZ index is intact. The footer is incomplete.',
      ],
      'gzip-tail': [
        'Gzip 数据完整，末尾校验值或长度缺失。',
        'The gzip payload is complete. Checksum or length bytes are missing.',
      ],
      missing: ['找不到文件。', 'File missing.'],
      empty: ['文件大小是 0 字节。', 'The file is empty.'],
      zeros: ['整个文件都是零字节。', 'The file contains only zeroes.'],
      xml: ['XML 内容不完整或格式错误。', 'Incomplete or malformed XML.'],
      root: ['文件类型与游戏不符。', 'Unexpected XML root.'],
      ticks: ['游戏时间数值异常。', 'Invalid game time.'],
      gzip: ['压缩数据不完整或 CRC 校验失败。', 'Truncated gzip data or a CRC error.'],
      zlib: ['压缩数据不完整或校验值不符。', 'Incomplete zlib data or checksum mismatch.'],
      'zlib-tail': [
        '压缩数据完整，末尾缺少校验字节。',
        'The compressed stream is complete but checksum bytes are missing.',
      ],
      xz: ['XZ 压缩数据校验失败。', 'XZ decompression or integrity check failed.'],
      identity: ['农场编号与目录名不符。', 'Farm ID differs from the folder name.'],
      pair: ['农场主档和人物信息不匹配。', 'Farm and player files do not match.'],
      date: ['游戏日期异常。', 'Invalid in-game date.'],
      length: ['文件头记录的长度和实际长度不符。', 'Declared length differs from file size.'],
      nbt: ['世界数据不完整或标签格式错误。', 'Incomplete or malformed world NBT.'],
      'nbt-data': ['世界文件缺少 Data 节点。', 'Missing world Data compound.'],
      region: ['区域文件大小、区块位置或长度异常。', 'Invalid region size, chunk location or length.'],
      database: ['世界数据库的清单缺失或无效。', 'Missing or invalid world database manifest.'],
      chunks: ['地图数据块不完整。', 'Incomplete map records.'],
      trailing: ['压缩数据后有多余内容。', 'Unexpected data after the compressed stream.'],
      header: ['存档头部损坏或格式不符。', 'Missing or invalid save header.'],
      limit: ['超出深度校验的读取上限。', 'Detailed checks reached the read limit.'],
      encoding: ['暂不支持该文件的文字编码。', 'Unsupported text encoding.'],
      version: ['暂不支持该版本的全部数据块。', 'Some records in this version are unsupported.'],
      codec: ['暂不支持这种压缩格式。', 'Unsupported compression format.'],
      unknown: [
        '未识别格式，只核对文件大小和指纹。',
        'Unknown format. Checked file size and fingerprint only.',
      ],
      fields: ['未读到完整的进度字段。', 'Some progress fields could not be read.'],
      bedrock: [
        '已核对数据库入口，未检查每个区块。',
        'Database pointer checked. Individual chunks were not verified.',
      ],
      corrupt: [
        '备份与入库时的记录不符或无法读取，已禁止写回。',
        'Archive unreadable or changed since capture. Restore blocked.',
      ],
      quarantine: ['这份原件仅供检查和导出。', 'This pre-repair copy is for inspection or export only.'],
    };
    const tests = {
      read: ['文件非空', 'Nonempty file'],
      header: ['存档头', 'Header'],
      xml: ['完整 XML 文档', 'Complete XML document'],
      gzip: ['Gzip 与 CRC', 'Gzip and CRC'],
      zlib: ['Zlib 与校验值', 'Zlib checksum'],
      xz: ['XZ 完整性', 'XZ integrity'],
      ticks: ['游戏时钟', 'Game clock'],
      identity: ['农场编号和日期', 'Farm ID and date'],
      companion: ['人物文件', 'Player file'],
      nbt: ['NBT 结构', 'NBT structure'],
      region: ['区域索引', 'Region indexes'],
      db: ['数据库清单', 'Database manifest'],
      chunks: ['地图数据块', 'Map records'],
      length: ['文件长度', 'File length'],
    };
    const methods = {
      'bedrock-header': [
        '按正文记录的版本和长度补上文件头',
        'Build the header from the declared version and payload size',
      ],
      'xz-tail': ['补全 XZ 压缩流尾部', 'Restore the XZ footer'],
      'gzip-tail': ['补全 Gzip 校验值和原始长度', 'Restore the gzip checksum and size'],
      'zlib-tail': ['补全压缩校验尾部', 'Restore the missing checksum'],
      padding: ['移除完整 XML 末尾的空字节', 'Remove trailing XML padding'],
      'farm-old': ['使用游戏保留的上一对农场存档', 'Use the previous farm and player files'],
      'world-old': ['使用游戏保留的世界元数据', 'Use earlier world metadata'],
      sibling: ['使用同目录的旧存档', 'Use a neighboring backup'],
      backup: ['使用备份库里的旧版本', 'Use an earlier library backup'],
      restore: ['从备份回档', 'Restore backup'],
      finish: ['保留实况版本', 'Keep a review copy'],
      recreate: ['找回存档', 'Recreate save'],
    };
    const changedContent = (method) =>
      ['padding', 'zlib-tail', 'gzip-tail', 'xz-tail', 'bedrock-header'].includes(method);
    const methodName = (method) => words(methods, method);
    const stateName = (h) => words(status, h?.status, tr('未校验', 'Unchecked'));
    const explain = (h) =>
      h?.method === 'padding'
        ? tr('XML 文档结束后有多余的空字节。', 'A complete XML document is followed by zero padding.')
        : words(reason, h?.code, words(errors, h?.code));
    const usable = (d) => !d.raw && ['ok', 'partial'].includes(d.health?.status);
    const checks = new Map();
    function tag(h) {
      return `<span class="healthFlag ${h?.status || 'blocked'}">${esc(stateName(h))}</span>`;
    }
    function value(h) {
      if (!h.value) return '';
      if (h.field === 'farm') {
        const [year, season, day] = h.value.split('/');
        const translated = words(
          {
            spring: ['春', 'Spring'],
            summer: ['夏', 'Summer'],
            fall: ['秋', 'Fall'],
            winter: ['冬', 'Winter'],
          },
          season,
          season
        );
        return tr(
          '第 ' + year + ' 年　' + translated + ' ' + day + ' 日',
          'Year ' + year + ' · ' + translated + ' ' + day
        );
      }
      const labels = {
        ticks: ['游戏刻', 'Ticks'],
        world: ['世界时间', 'World time'],
        chunks: ['数据块', 'Records'],
      };
      return words(labels, h.field) + '  ' + h.value;
    }
    function brief() {
      const state = view(),
        h = state.health;
      if (!h)
        return state.vacant
          ? `<p class="warnText">${tr('这个位置已没有存档。可从备份记录中找回。', 'No save at this location. Recreate it from Backups.')}</p>`
          : '';
      const damaged = h.status === 'bad';
      const note =
        damaged || h.status === 'blocked'
          ? (state.active.dir ? h.file + ' · ' : '') + explain(h)
          : h.status === 'partial'
            ? explain(h)
            : value(h);
      return `<section class="healthBrief">
       <div class="line">${tag(h)}${note ? `<small>${esc(note)}</small>` : ''}</div>
       <div class="line">${button('inspectLive', tr('校验存档', 'Check save'), 'btn')}
       ${damaged && !state.active.session ? button('repair', tr('尝试修复', 'Try repair'), 'btn repairBtn') : ''}
       ${!state.active.session ? button('saveFolder', tr('存档目录', 'Save folder'), 'link', '', 'folder') : ''}</div>
      </section>`;
    }
    function report(d) {
      const h = d.health;
      const source = d.id === 'live' ? view().active.name : title(entry(d.id));
      const details = [
        d.verified ? tr('备份指纹一致', 'Archive fingerprint matches') : '',
        ...(h.checks || []).map((x) => words(tests, x) + (x === 'region' ? ' × ' + h.regions : '')),
      ].filter(Boolean);
      const file = (h.file || '') + (h.line ? tr('，第 ', ' · line ') + h.line + tr(' 行', '') : '');
      return `<div class="healthReport">
       <div class="line">${tag(h)}<b>${esc(source)}</b></div>
       ${file ? `<code>${esc(file)}</code>` : ''}
       ${h.code ? `<p class="healthReason">${esc(explain(h))}</p>` : ''}
       ${details.length ? `<p>${tr('已通过　', 'Passed　')}${esc(details.join(' · '))}</p>` : ''}
       ${h.value ? `<b>${esc(value(h))}</b>` : ''}
       ${
         d.hash
           ? `<details><summary>${esc([d.files + tr(' 个文件', ' files'), bytes(d.bytes), d.modified ? time(d.modified) : ''].filter(Boolean).join(' · '))}</summary>
       ${d.primary ? `<small>${tr('主文件 SHA-256', 'Main file SHA-256')}</small><code>${esc(d.primary)}</code>` : ''}
       <small>${tr('整份存档指纹', 'Full snapshot fingerprint')}</small><code>${esc(d.hash)}</code></details>`
           : ''
       }
       ${usable(d) ? `<p class="checkLimits">${tr('游戏版本、模组和 DLC 也会影响读档。请在游戏内载入一次。', 'Open this save in the game to check version, mod and DLC compatibility.')}</p>` : ''}
      </div>`;
    }
    async function check(id) {
      const data = await api('inspect', { id });
      if (id === 'live') {
        const state = view();
        if (data.hash !== (state.live || state.raw)?.hash) update(await api('status'));
        else if (data.hash) {
          state.live = data.raw ? null : data;
          state.raw = data.raw ? data : null;
          state.health = data.health;
          state.issue = data.raw ? data.health.code : '';
        }
      } else checks.set(id, data);
      render();
      return data;
    }
    function present(d) {
      const live = d.id === 'live',
        v = entry(d.id),
        state = view();
      const canApply =
        !live &&
        usable(d) &&
        !state.active.session &&
        v &&
        (state.live || state.raw || state.vacant) &&
        v.hash !== state.live?.hash &&
        (!v.basedOn || v.basedOn === state.raw?.hash);
      show(
        tr('存档校验', 'Save check'),
        report(d) +
          `<div class="deskFoot">${button('close', tr('关闭', 'Close'), 'subtle')}
        ${!live && d.verified ? button('export', tr('导出', 'Export'), 'btn', attr(d.id)) : ''}
        ${live && d.health.status === 'bad' && !state.active.session ? button('repair', tr('尝试修复', 'Try repair'), 'btn repairBtn') : ''}
        ${!live && !v.raw && d.health.code === 'corrupt' && !state.active.session ? button('repairBackup', tr('尝试修复备份', 'Try backup repair'), 'btn repairBtn', attr(d.id)) : ''}
        ${canApply ? button('applyCopy', tr('使用这份存档', 'Use this save'), 'btn solid', attr(d.id)) : ''}
      </div>`,
        'inspect'
      );
    }
    async function rebuild(id, manual = false) {
      const target = entry(id);
      if (!target || target.raw) throw new Error('entry');
      const path = manual ? $('replicaPath').value.trim() : '';
      if (manual && !path) throw new Error('path');
      let data;
      try {
        data = await api('repairBackup', { id, expected: target.hash, path });
      } catch (e) {
        if (e.message !== 'archive-source') throw e;
        show(
          tr('需要一份相同的存档', 'Matching copy needed'),
          `<p>${tr('无法自动恢复这份备份。如果其他设备上还留着副本，可以选来核对。只有整份存档与入库时完全一致才会采用。', 'Automatic repair failed. Choose a copy from another device. Only an exact match to the original snapshot will be used.')}</p>
        <div class="deskForm"><label for="replicaPath">${esc(view().active.name)}</label>
        <div class="line"><input maxlength="4096" id="replicaPath" placeholder="${tr('本机完整路径', 'Full local path')}">${button('chooseReplica', tr('浏览', 'Browse'), 'btn')}</div></div>
        <p>${tr('原备份和游戏目录保持不变。', 'The original backup and game folder stay unchanged.')}</p>
        <div class="deskFoot">${button('close', tr('取消', 'Cancel'), 'subtle')}${button('rebuildFrom', tr('核对并修复', 'Verify and repair'), 'btn solid', attr(id))}</div>`,
          'replica'
        );
        return;
      }
      update(data);
      for (const v of view().active.entries) if (v.hash === target.hash) checks.delete(v.id);
      const d = await check(id);
      if (!d.verified) return present(d);
      show(
        tr('备份已修复', 'Backup repaired'),
        `<p>${tr('已保存一份与入库时完全一致的副本，原文件未改动。游戏存档也没有变化。', 'An exact replica is ready. The original files and the live save are unchanged.')}</p>${report(d)}
        <div class="deskFoot">${button('close', tr('关闭', 'Close'), 'subtle')}${button('export', tr('导出副本', 'Export copy'), 'btn solid', attr(id))}</div>`,
        'rebuilt'
      );
    }
    async function chooseReplica() {
      const choice = await api('choose', { directory: view().active.dir });
      if (choice.path) $('replicaPath').value = choice.path;
    }
    async function checkAll() {
      const list = view().active.entries.slice();
      const done = [],
        broken = [],
        limited = [],
        raw = [],
        memo = new Map();
      let stop = false;
      show(
        tr('校验备份', 'Check backups'),
        `<p id="scanProgress" role="status"></p><progress id="scanMeter" max="${list.length}" value="0"></progress>
        <div class="deskFoot"><button type="button" id="stopChecks" class="btn">${tr('检查完这份后停止', 'Stop after this backup')}</button></div>`,
        'scanning'
      );
      $('deskDialogBody').inert = false;
      $('stopChecks').onclick = () => {
        stop = true;
        $('stopChecks').disabled = true;
      };
      for (const v of list) {
        if (stop) break;
        $('scanProgress').textContent = `${done.length + 1} / ${list.length}　${title(v)}`;
        const key = v.hash + ':' + v.primary + ':' + v.bytes + ':' + v.files + ':' + !!v.raw;
        const d = memo.has(key) ? { ...memo.get(key), id: v.id } : await api('inspect', { id: v.id });
        memo.set(key, d);
        checks.set(v.id, d);
        done.push(v);
        if (v.raw && d.verified) raw.push(v);
        else if (!usable(d)) broken.push(v);
        else if (d.health.status === 'partial') limited.push(v);
        $('scanMeter').value = done.length;
      }
      render();
      show(
        stop ? tr('已停止校验', 'Checks stopped') : tr('备份校验完成', 'Checks complete'),
        `<p>${tr('已检查 ', 'Checked ')}${done.length} / ${list.length}</p><div class="knownPaths">
       <div><b>${tr('结构通过', 'Passed')}</b><span>${done.length - broken.length - limited.length - raw.length}</span></div>
       <div><b>${tr('部分校验', 'Limited')}</b><span>${limited.length}</span></div>
       <div><b>${tr('隔离原件', 'Isolated')}</b><span>${raw.length}</span></div>
       <div><b>${tr('异常', 'Issues')}</b><span>${broken.length}</span></div>
       </div>${broken
         .slice(0, 25)
         .map(
           (v) =>
             `<div class="line">${button('inspectCopy', tr('查看', 'Inspect'), 'btn', attr(v.id))}<b>${esc(title(v))}</b><small>${esc(time(v.created))}</small></div>`
         )
         .join('')}
       <p>${tr('每份备份的结果见列表。写回前会再次校验。', 'See each result in Backups. Every restore checks the selected copy again.')}</p>
       <div class="deskFoot">${button('close', tr('完成', 'Done'), 'btn solid')}</div>`,
        'checkedAll'
      );
    }
    async function repair() {
      const state = view();
      if (!state.raw) throw new Error('changed');
      let result;
      try {
        result = await api('repair', { expected: state.raw.hash });
      } catch (e) {
        if (e.message !== 'unrepairable') throw e;
        show(
          tr('没有可用的修复副本', 'No usable repair found'),
          `<p>${tr('原件未修改。没有找到完整的备用文件，也无法从现有数据补回缺失的内容。', 'The original is unchanged. No suitable copy was found and missing data could not be recovered.')}</p>
        <p>${tr('如果另一台设备上有存档，先复制到本机，再导入校验。', 'You can import a save copied from another device for checking.')}</p><div class="deskFoot">${button('close', tr('关闭', 'Close'), 'subtle')}${button('importB', tr('导入存档', 'Import save'), 'btn solid')}</div>`,
          'noRepair'
        );
        return;
      }
      update(result);
      const v = entry(result.created),
        d = await check(v.id);
      if (!usable(d)) return present(d);
      const repaired = changedContent(v.method);
      show(
        repaired
          ? tr('修复副本已生成', 'Repair copy ready')
          : tr('找到可回档的版本', 'Earlier save available'),
        `<div class="repairSource"><b>${esc(methodName(v.method))}</b>
        <p>${repaired ? tr('原件还没有修改。确认写回前，会再核对一次。', 'The original is unchanged. It will be verified again before restoring.') : tr('原件还没有修改。使用旧版可能会回到较早的进度。', 'The original is unchanged. Using an earlier version may roll back progress.')}</p>
        ${v.modified ? `<small>${tr('主文件时间　', 'Main file　')}${esc(time(v.modified))}</small>` : ''}
        </div>${report(d)}<p>${tr('副本暂存 3 天。写回后，这份副本和损坏的原件都会长期保留。', 'This copy is kept for 3 days. Applying it keeps both files permanently.')}</p>
        <div class="deskFoot">${button('close', tr('稍后再说', 'Later'), 'subtle')}${button('export', tr('导出副本', 'Export copy'), 'btn', attr(v.id))}${button('applyCopy', repaired ? tr('使用修复副本', 'Use repair') : tr('用这份回档', 'Restore this copy'), 'btn solid', attr(v.id))}</div>`,
        'repaired'
      );
    }
    function receipt() {
      const state = view(),
        p = state.active,
        r = p.last;
      if (!r || p.session) return '';
      const pre = r.entry && entry(r.entry),
        same = r.after === state.live?.hash;
      const text = same
        ? tr('写回后指纹一致', 'Restored fingerprint verified')
        : tr('当前文件已有变化', 'Save has changed since');
      const desc = pre
        ? (pre.raw ? tr('原件已隔离', 'Original isolated') : tr('回档前存档', 'Previous save')) +
          ' · ' +
          remaining(pre)
        : r.entry
          ? tr('临时副本已到期', 'Temporary copy expired')
          : '';
      return `<section class="restoreReceipt">
       <div><b>${esc(methodName(r.method))}</b> <span class="${same ? 'good' : ''}">${text}</span>
       <small>${esc([time(r.at), desc].filter(Boolean).join('　·　'))}</small></div>
       <div class="line">${pre && (!checks.has(pre.id) || checks.get(pre.id).verified) ? button('exportOriginal', tr('导出原件', 'Export original'), 'link', attr(pre.id)) : ''}
       ${same && pre && !blocked(pre) ? button('undoRestore', tr('撤销回档', 'Undo restore'), 'btn', attr(pre.id)) : ''}
       ${same && (p.game !== 'other' || p.steam?.appID) ? button('playGame', tr('启动游戏验档', 'Check in game'), 'btn', '', 'ico-game') : ''}
       </div></section>`;
    }
    function history(v) {
      const result = checks.get(v.id);
      if (v.rebuilt && (!result || result.verified))
        return `<small>${tr('已修复备份', 'Backup repaired')}</small>`;
      if (result && !result.verified)
        return `<span class="healthFlag bad">${tr('备份校验失败', 'Archive check failed')}</span>`;
      if (result && !v.raw) return tag(result.health);
      if (v.raw) return `<span class="healthFlag bad">${tr('原件已隔离', 'Original isolated')}</span>`;
      if (v.method) return `<small>${esc(methodName(v.method))}</small>`;
      return '';
    }
    const blocked = (v) =>
      v.raw ||
      (v.basedOn && v.basedOn !== view().raw?.hash) ||
      (checks.has(v.id) && !usable(checks.get(v.id)));
    return {
      invalid: (v) => checks.has(v.id) && !checks.get(v.id).verified,
      limited: (v) => checks.get(v.id)?.health?.status === 'partial',
      checkAll,
      rebuild,
      chooseReplica,
      brief,
      report,
      check,
      present,
      repair,
      receipt,
      history,
      methodName,
      usable,
      blocked,
    };
  };
})(globalThis);
