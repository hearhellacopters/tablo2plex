const assert=require('node:assert/strict'),http=require('node:http')
const {PassThrough}=require('node:stream'),{EventEmitter}=require('node:events')
const {feed,parse,pending}=require('../src/timed-feed')
const media=new URL('http://127.0.0.1/list')
let playlist='#EXTM3U\n', ts=Date.now()
for(let i=0;i<12;i++){
 const seconds=i<6?6:2
 playlist+='#EXT-X-PROGRAM-DATE-TIME:'+new Date(ts).toISOString()+'\n#EXTINF:'+seconds+',\n/'+i+'\n'
 ts+=seconds*1000
}
assert.equal(pending(parse(playlist,media)).length,10)
let bad=0,got=[],opens=0
const server=http.createServer((req,res)=>{
 if(req.url==='/list')return res.end(playlist)
 const n=Number(req.url.slice(1))
 if(n===6 && ++bad<3){res.statusCode=503;return res.end()}
 const b=Buffer.alloc(188,n);b[0]=71;res.end(b)
})
const sink=new PassThrough()
sink.on('data',b=>{got.push(b[1]);if(got.length===10)setImmediate(()=>sink.destroy())})
function spawn(){
 const proc=new EventEmitter()
 proc.stdin=proc.stdout=new PassThrough()
 proc.kill=()=>proc.stdin.destroy()
 return proc
}
server.listen(0,'127.0.0.1',async()=>{
 try {
  await feed(sink,async()=>{opens++;return 'http://127.0.0.1:'+server.address().port+'/list'},spawn,console.log,undefined,async b=>b).catch(e=>{if(e.name!=='AbortError')throw e})
  assert.equal(opens,2)
  assert.deepEqual(got,[2,3,4,5,6,7,8,9,10,11])
  console.log('PASS retry after two errors, no repeats or gaps')
 }finally{server.close()}
})
