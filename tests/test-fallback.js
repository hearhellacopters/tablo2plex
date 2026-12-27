const assert=require('node:assert/strict')
const {PassThrough}=require('node:stream')
const {route}=require('../src/timed-feed')
async function test(){
    for (const playlist of ['#EXTM3U\n#EXTINF:5,\nunknown.ts',
         '#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:5,\nseg.m4s',
         '#EXTM3U\n#EXT-X-PROGRAM-DATE-TIME:2026-12-26T00:00:00Z\n#EXTINF:2,\nseg.ts']){
        const sink=new PassThrough()
        sink.setHeader=()=>{}
        let opens=0,fallback=0
        global.fetch=async url=>new Response(url.pathname==='/live'?playlist:'invalid')
        const url='http://localhost/live'
        const key=require.resolve('../src/resilient')
        require(key)
        require.cache[key].exports=async (res,get)=>{
            assert.equal(res,sink)
            assert.equal(await get(),url)
            assert(!res.writableEnded)
            fallback++
        }
        await route(sink,async()=>{opens++;return url},()=>assert.fail(),()=>{})
        assert.equal(opens,1)
        assert.equal(fallback,1)
        sink.destroy()
    }
    console.log('PASS incompatible feed fallback without duplicate tuner request')
}
test().catch(e=>{console.error(e);process.exitCode=1})
