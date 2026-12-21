// Refresh the list and backing array only. PresetManager.updateList selects the
// imported item and emits change, which would replace unsaved editor settings.
export function installPreset(ctx, rel, preset) {
    const [folder, file] = rel.split('/');
    const apiId = {
        'OpenAI Settings': 'openai',
        'TextGen Settings': 'textgenerationwebui',
        'KoboldAI Settings': 'kobold',
        'NovelAI Settings': 'novel',
    }[folder];
    const manager = ctx.getPresetManager?.(apiId);
    const select = manager?.select?.options ? manager.select : manager?.select?.[0];
    const { presets, preset_names: names } = manager?.getPresetList?.() || {};
    if (
        !select?.options ||
        !Array.isArray(presets) ||
        !names ||
        !preset ||
        typeof preset !== 'object' ||
        Array.isArray(preset)
    )
        throw Error('预设列表尚未就绪');
    const name = file.replace(/\.json$/i, '');
    if (!name || ['__proto__', 'prototype', 'constructor'].includes(name)) throw Error('预设名称无效');
    const keyed = Array.isArray(names);
    const index = keyed ? names.indexOf(name) : Object.hasOwn(names, name) ? Number(names[name]) : -1;
    const slot = index < 0 ? presets.length : index;
    const value = keyed ? name : String(slot);
    const old = select.selectedIndex;
    if (index < 0) {
        if (keyed) names.push(name);
        else names[name] = slot;
    }
    presets[slot] = preset;
    if (!Array.from(select.options).some((x) => x.value === value)) {
        select.add(new Option(name, value));
        select.selectedIndex = old;
    }
    if (manager.select?.data?.('select2')) manager.select.trigger('change.select2');
}

export function companion(rows, chat, mode) {
    if (chat.id !== 'chats' || !/^chats\/[^/]+\/[^/]+\.jsonl$/i.test(chat.path)) return {};
    const path = 'characters/' + chat.path.split('/')[1] + '.png';
    const card = rows.find((x) => x.path === path);
    const dest = mode === 'push' ? 'b' : 'a';
    if (card?.[dest]) return { existing: true, different: !!card.a && !!card.b && !card.same };
    if (!card || card.blocked) return { problem: '找不到可传输的对应 PNG，请先检查角色卡。' };
    return { card };
}

export function portraits(api) {
    const cache = new Map(),
        jobs = new Map(),
        queue = [];
    let busy = 0;
    function drain() {
        while (busy < 2 && queue.length) {
            const job = queue.shift();
            if (!job.img.isConnected) continue;
            busy++;
            const { id, req } = job;
            if (cache.has(id)) {
                job.img.src = cache.get(id);
                busy--;
                continue;
            }
            if (!jobs.has(id))
                jobs.set(
                    id,
                    api('thumbnail42', req)
                        .then(({ jpeg, local }) => {
                            if (local) {
                                if (cache.size >= 72) cache.delete(cache.keys().next().value);
                                cache.set(id, req.localUrl);
                                return req.localUrl;
                            }
                            if (!jpeg || jpeg.length > 350000 || !jpeg.startsWith('/9j/')) throw Error('预览无效');
                            const src = 'data:image/jpeg;base64,' + jpeg;
                            if (cache.size >= 72) cache.delete(cache.keys().next().value);
                            cache.set(id, src);
                            return src;
                        })
                        .finally(() => jobs.delete(id)),
                );
            jobs.get(id)
                .then((src) => {
                    if (job.img.isConnected) job.img.src = src;
                })
                .catch(() => {
                    if (req.localUrl) job.img.src = req.localUrl;
                    else job.img.onerror?.();
                })
                .finally(() => {
                    busy--;
                    drain();
                });
        }
    }
    const observer =
        typeof IntersectionObserver === 'function'
            ? new IntersectionObserver(
                  (entries) => {
                      for (const e of entries)
                          if (e.isIntersecting) {
                              observer.unobserve(e.target);
                              e.target.loadThumb?.();
                          }
                  },
                  { rootMargin: '70px' },
              )
            : null;
    return {
        clear() {
            observer?.disconnect();
            queue.length = 0;
        },
        show(img, req) {
            const id = JSON.stringify([req.peer, req.hash, req.localHash, req.rel, req.localRel]);
            if (cache.has(id)) {
                img.src = cache.get(id);
                return;
            }
            img.loadThumb = () => {
                queue.push({ img, id, req });
                drain();
            };
            if (observer) observer.observe(img);
            else queueMicrotask(img.loadThumb);
        },
    };
}
