// Run on stdin inside the tuner image, with --network=none.
const {normalize}=require('../src/timed-feed')
const {execFileSync}=require('node:child_process')
const assert=require('node:assert/strict')
function sample(v,a,size) {
    return execFileSync('ffmpeg',['-loglevel','error','-f','lavfi','-i','color=size='+size+':rate=30','-f','lavfi','-i','anullsrc=r=48000:cl=stereo','-t','2','-c:v','libx264','-threads','2','-c:a','aac','-streamid','0:'+v,'-streamid','1:'+a,'-f','mpegts','pipe:1'])
}
async function check(){
    const signal=new AbortController().signal
    const ad=await normalize(sample(256,257,'640x360'),signal)
    const show=await normalize(sample(481,492,'1280x720'),signal)
    const input=execFileSync('ffmpeg',['-v','quiet','-dts_delta_threshold','0.8','-merge_pmt_versions','1','-f','mpegts','-i','pipe:0','-map','0:v:0','-map','0:a:0','-c','copy','-f','mpegts','pipe:1'],{input:Buffer.concat([ad,show])})
    const {streams}=JSON.parse(execFileSync('ffprobe',['-v','quiet','-count_packets','-show_streams','-of','json','pipe:0'],{input}))
    assert.equal(Number(streams[0].nb_read_packets),120)
    assert(Number(streams[1].nb_read_packets)>180)
    console.log('PASS video and audio survived change of stream IDs')
}
check().catch(err=>{console.error(err.message.slice(0,180));process.exitCode=1})
