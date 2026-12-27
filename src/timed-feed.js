'use strict'
const {setTimeout:pause}=require('node:timers/promises')
const {once}=require('node:events')

// Tablo supplies a rolling MPEG-TS playlist. The duration of an ad segment
// can be much shorter than the advertised target duration.
function parse(text,base) {
    if (!text.startsWith('#EXTM3U') || /^#EXT-X-(KEY|MAP|BYTERANGE):/m.test(text)) throw Error('unsupported')
    const parts=[]
    let start,duration
    for (const line of text.split(/\r?\n/)) {
        if (line.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) start=Date.parse(line.slice(25))
        if (line.startsWith('#EXTINF:')) duration=Math.round(parseFloat(line.slice(8))*1000)
        if (!line || line.startsWith('#')) continue
        const url=new URL(line,base)
        if (url.origin!==base.origin || !Number.isFinite(start) || !(duration>0 && duration<30000)) throw Error('unsupported')
        parts.push({start,end:start+duration,url})
        start=duration=undefined
    }
    if (!parts.length) throw Error('empty')
    return parts
}
function pending(parts,cursor,delay=36000) {
    const from=cursor ?? (parts.at(-1).end-delay)
    return parts.filter(p=>p.start>=from-100)
}
// The station and inserted ads can use unrelated program maps. Assign
// stable stream IDs per segment before the continuous clock repair pass.
function normalize(data,signal) {
    return new Promise((resolve,reject)=>{
        const proc=require('node:child_process').spawn('ffmpeg',[
            '-nostdin','-loglevel','error','-copyts','-f','mpegts','-i','pipe:0',
            '-map','0:v:0','-map','0:a:0','-c','copy','-mpegts_copyts','1',
            '-f','mpegts','pipe:1'
        ],{stdio:['pipe','pipe','ignore'],signal,timeout:4000,killSignal:'SIGKILL'})
        const chunks=[]
        let size=0
        proc.on('error',reject)
        proc.stdin.on('error',()=>{})
        proc.stdout.on('data',b=>{
            size+=b.length
            if(size>24*1024*1024)proc.kill('SIGKILL')
            else chunks.push(b)
        })
        proc.once('close',code=>{
            if(code!==0 || !size || size%188)reject(Error('remux'))
            else resolve(Buffer.concat(chunks))
        })
        proc.stdin.end(data)
    })
}
async function feed(res,acquire,spawn,log,delay,convert=normalize) {
    const controller=new AbortController(), signal=controller.signal
    let child, cursor, media, last=Date.now(), failures=0, lastStart, missed=0
    function close(){
        controller.abort()
        if(child && child.exitCode==null) child.kill('SIGKILL')
    }
    res.once('close',close)
    res.once('error',close)
    async function read(url,limit){
        const r=await fetch(url,{signal:AbortSignal.any([signal,AbortSignal.timeout(3500)]),redirect:'error'})
        if (!r.ok) {await r.body?.cancel();throw Error('http')}
        let size=0
        const chunks=[]
        for await (const b of r.body) {
            size+=b.length
            if(size>limit) throw Error('oversize')
            chunks.push(b)
        }
        return Buffer.concat(chunks)
    }
    try {
        while (!signal.aborted) {
            try {
                if (!media) {
                    const master=new URL(await acquire())
                    const t=(await read(master,2097152)).toString()
                    const line=t.split(/\r?\n/).find(l=>l&&!l.startsWith('#'))
                    const path=t.includes('#EXTINF:')?master:new URL(line,master)
                    if (!line || path.origin!==master.origin) throw Error('unsupported')
                    media=path
                }
                const list=parse((await read(media,2097152)).toString(),media)
                const todo=pending(list,cursor,delay)
                if (!todo.length) {
                    if(Date.now()-last>12000) throw Error('stalled')
                    await pause(900,undefined,{signal})
                    continue
                }
                for(const p of todo) {
                    if (signal.aborted) return
                    if (lastStart!=null && (p.start<=lastStart || p.start<cursor-100)) continue
                    let data
                    try {
                        data=await read(p.url,16*1024*1024)
                        if (!data.length || data.length%188 || data[0]!==71) throw Error('invalid')
                        data=await convert(data,signal)
                    } catch(e) {
                        if(signal.aborted) return
                        if(!child && ['invalid','remux','oversize'].includes(e.message)) throw Error('unsupported')
                        if(++missed<3) throw e
                        // A permanently missing segment must not block the show.
                        log('unavailable segment after retries, advancing '+(p.end-p.start)+' ms')
                        cursor=p.end;lastStart=p.start;missed=0
                        continue
                    }
                    if (!child) {
                        child=spawn('ffmpeg',['-nostdin','-loglevel','error','-dts_delta_threshold','0.8',
                            '-merge_pmt_versions','1','-f','mpegts','-i','pipe:0','-map','0:v:0','-map','0:a:0',
                            '-c','copy','-f','mpegts','pipe:1'],{stdio:['pipe','pipe','ignore']})
                        child.on('error',close)
                        child.on('close',close)
                        child.stdin.on('error',close)
                        child.stdout.pipe(res,{end:false})
                    }
                    if(cursor!=null && p.start>cursor+100)log('station timeline gap '+(p.start-cursor)+' ms')
                    if(!child.stdin.write(data)) await once(child.stdin,'drain',{signal})
                    cursor=p.end;lastStart=p.start;last=Date.now();missed=failures=0
                }
                await pause(650,undefined,{signal})
            } catch(e) {
                if (signal.aborted) break
                if (++failures>6 || e.message==='unsupported' || (!child && failures>=2)) break
                if (failures%2===0) media=null
                log('retrying same timeline position, attempt '+failures)
                await pause(400*failures,undefined,{signal})
            }
        }
    } finally {
        res.off('close',close)
        res.off('error',close)
        close()
        if (child && !res.destroyed)res.end()
    }
    return Boolean(child)
}

// No second tuner request unless the station cannot use the timed path.
// Only switch before video starts so two sources never share the response.
async function route(res,acquire,spawn,log) {
    res.setHeader('Content-Type','video/mp2t')
    let current
    const open=async()=>{ current=await acquire();return current }
    try {
        if(await feed(res,open,spawn,log))return
    } catch {
        if(res.headersSent || res.writableEnded || res.destroyed)return
    }
    if(res.destroyed || res.writableEnded || res.headersSent)return
    log('using standard tuner for this feed')
    return require('./resilient')(res,async()=>{
        if(current){const url=current;current=null;return url}
        return acquire()
    },spawn,log)
}
module.exports={feed,parse,pending,normalize,route}
