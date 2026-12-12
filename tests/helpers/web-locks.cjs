'use strict';

const assert = require('node:assert/strict');

function createExclusiveWebLocks() {
  const lockTails = new Map();
  // Independent, FIFO exclusive Web Locks per simulated browser instance.
  return {request(name,options,callback){
    assert.equal(options.mode,"exclusive");
    const prior=lockTails.get(name)||Promise.resolve();
    let release;const tail=new Promise(resolve=>{release=resolve});
    lockTails.set(name,tail);
    return prior.then(()=>callback({name,mode:"exclusive"})).finally(()=>{
      release();if(lockTails.get(name)===tail)lockTails.delete(name);
    });
  }};
}

module.exports = {createExclusiveWebLocks};
