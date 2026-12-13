import {link,mkdir,readFile,unlink,writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {receiptSchema} from '../../adaptive.mjs';

export async function writeGuideReceipt(out,log,value,need){
  const receipt=receiptSchema.parse(value);
  const folder=path.join(out,'receipts');
  await mkdir(folder,{recursive:true});
  const file=path.join(folder,receipt.id+'.json');
  const bytes=JSON.stringify(receipt,null,2)+'\n';
  const tmp=path.join(folder,randomUUID()+'.tmp');
  await writeFile(tmp,bytes,{flag:'wx',mode:0o600});
  try{await link(tmp,file);}catch(error){
    if(error.code!=='EEXIST'||await readFile(file,'utf8')!==bytes)throw error;
  }finally{await unlink(tmp);}
  log({event:'guideReceipt',uri:receipt.uri,expected:need.expected,file:path.relative(out,file)});
}
