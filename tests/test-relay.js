const {PassThrough} = require('stream'), {EventEmitter}=require('events'), assert=require('assert')
const relay=require('../src/resilient')
const out=new PassThrough()
out.setHeader=()=>{}
let calls=0, bytes='', stopped=0
out.on('data',b=>bytes+=b)
function spawn(){
    const p=new EventEmitter()
    p.stdout=new PassThrough()
    p.kill=()=>{p.signalCode='SIGTERM';stopped++;setImmediate(()=>p.emit('close'))}
    if(calls===1){setImmediate(()=>{p.stdout.end('one');p.exitCode=1;p.emit('close')})}
    if(calls===3)setImmediate(()=>p.stdout.write('two'))
    return p
}
relay(out,async()=>{calls++;return 'test'},spawn,()=>{},{stall:60,delay:5})
setTimeout(()=>{
    assert.equal(bytes,'onetwo')
    assert.equal(calls,3)
    out.destroy()
    setTimeout(()=>{assert.equal(stopped,2);assert.equal(calls,3);console.log('exit, stall, reconnect and disconnect OK')},100)
},100)
