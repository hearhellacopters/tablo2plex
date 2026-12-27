'use strict'
// Keep the same MPEG-TS response open while reacquiring an interrupted IPTV feed.
module.exports = function relay(res, acquire, spawn, log, options = {}) {
    const stall = options.stall || 13500
    let child, retry, watchdog, stopped = false, failures = 0
    function stopChild(p) {
        if (!p || p.exitCode != null || p.signalCode) return
        p.stdout.unpipe(res)
        p.kill('SIGTERM')
        setTimeout(() => {
            if (p.exitCode == null && !p.signalCode) p.kill('SIGKILL')
        }, 2000).unref()
    }
    function close() {
        stopped = true
        clearTimeout(retry)
        clearTimeout(watchdog)
        stopChild(child)
    }
    function again() {
        clearTimeout(watchdog)
        if (stopped || res.destroyed) return
        if (++failures > 6) {
            if (!res.headersSent) res.statusCode = 503
            res.end()
            return
        }
        log('reconnecting IPTV feed, attempt ' + failures)
        retry = setTimeout(start, options.delay || Math.min(1000 * 2 ** (failures-1), 10000))
    }
    async function start() {
        if (stopped || res.destroyed) return
        try {
            const url = await acquire()
            if (stopped || res.destroyed) return
            if (!url) throw Error()
            const proc = child = spawn('ffmpeg', ['-nostdin','-loglevel','error','-live_start_index',failures ? '-2' : '-6','-http_persistent','0','-http_multiple','0','-seg_max_retry','1','-dts_delta_threshold','0.8','-i',url,
                '-c','copy','-f','mpegts','pipe:1'], {stdio:['ignore','pipe','ignore']})
            const started = Date.now()
            function reset() {
                clearTimeout(watchdog)
                watchdog = setTimeout(() => {
                    if (res.writableNeedDrain) reset()
                    else stopChild(proc)
                }, stall)
            }
            reset()
            proc.stdout.on('data', () => {
                if (stopped || child !== proc) return
                if (Date.now()-started > 30000) failures = 0
                reset()
            })
            proc.stdout.pipe(res,{end:false})
            proc.on('error', () => log('IPTV worker error'))
            proc.once('close', () => {
                if (child !== proc) return
                child = null
                again()
            })
        } catch { again() }
    }
    res.once('close', close)
    res.once('error', close)
    res.setHeader('Content-Type','video/mp2t')
    start()
}
