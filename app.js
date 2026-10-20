import {createMotionEngine, defaultRig} from './engine.js';
import {importVideo, isVideoFile, VIDEO_ACCEPT} from './video-import.js';
import {createAvatarStudio} from './avatar-studio.js';
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const state = {image:null,video:null,imageUrl:null,videoUrl:null,videoDuration:0,rig:null,detectedRig:null,rigDraft:null,rigging:false,rigCancel:null,rigQueue:Promise.resolve(),rigError:null,selectedJoint:0,working:false,pendingFiles:0,cancel:null,jobs:[],activeJob:null,toastTimer:null,imageVersion:0,videoVersion:0,imageRequestVersion:0,videoRequestVersion:0,videoImport:null,videoInfo:null,videoDispose:null};
const engine = createMotionEngine({onProgress:updateProgress});
let avatarStudio;
let dbPromise;
function database(){if(!dbPromise)dbPromise=new Promise((resolve,reject)=>{const request=indexedDB.open('flowmotion-creations',1);request.onupgradeneeded=()=>request.result.createObjectStore('videos',{keyPath:'id'});request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});return dbPromise;}
async function storage(action,value){const db=await database();return new Promise((resolve,reject)=>{const transaction=db.transaction('videos',action==='getAll'?'readonly':'readwrite');const store=transaction.objectStore('videos');const request=action==='getAll'?store.getAll():action==='put'?store.put(value):store.delete(value);request.onsuccess=()=>{if(action==='getAll')resolve(request.result);};transaction.oncomplete=()=>resolve(request.result);transaction.onerror=()=>reject(transaction.error);transaction.onabort=()=>reject(transaction.error);});}
function showToast(message,error=false){const toast=$('#toast');toast.textContent=message;toast.classList.toggle('error',error);toast.hidden=false;clearTimeout(state.toastTimer);state.toastTimer=setTimeout(()=>{toast.hidden=true;},error?7000:4000);}
function showView(view,updateHash=true){if(!['studio','library','engine'].includes(view))view='studio';$$('.view').forEach(section=>{section.hidden=section.id!==`${view}-view`;});$$('.nav-item').forEach(button=>{const active=button.dataset.view===view;button.classList.toggle('active',active);if(active)button.setAttribute('aria-current','page');else button.removeAttribute('aria-current');});if(updateHash&&location.hash!==`#${view}`)history.replaceState(null,'',`#${view}`);if(view==='library')renderLibrary();const label=view==='studio'?'Editor':view==='library'?'Library':'About';document.title=`Flowmotion — ${label}`;$('#workspace-title').textContent=label;}
function setFormError(message=''){$('#form-error').textContent=message;$('#form-error').hidden=!message;}
function updateReadiness(){
  const avatarMode=avatarStudio?.mode==='avatar';
  const characterReady=avatarMode?avatarStudio.ready:Boolean(state.image);
  const loadingCharacter=avatarMode?avatarStudio.loading:state.rigging;
  const ready=Boolean(characterReady&&state.video&&!state.working&&!state.pendingFiles&&!loadingCharacter);
  avatarStudio?.setBusy(state.working);
  $('#generate-button').disabled=!ready;
  $('#generate-button span').textContent=state.working?'Processing…':'Animate';
  $('#generate-hint').textContent=state.working?'Keep this tab open during export.':loadingCharacter?(avatarMode?'Preparing your 3D character…':'Finding the character’s joints…'):state.pendingFiles?'Reading your file…':!characterReady&&!state.video?'Add both files to continue.':!characterReady?(avatarMode?'Add a full-body photo or a rigged model to continue.':'Add a character image to continue.'):!state.video?'Add a motion reference to continue.':!avatarMode&&!state.rig?'Adjust the character joints before animating.':'Ready to animate.';
  $('#adjust-rig').disabled=!state.image||state.working||state.rigging||Boolean(state.pendingFiles);
  $('#detect-rig').hidden=!state.image;
  $('#detect-rig').disabled=state.working||state.rigging||Boolean(state.pendingFiles);
  $('#cancel-import').hidden=!state.videoImport;
  $('#motion-change').hidden=!state.video;$('#motion-change').disabled=state.working;
  $('#character-change').hidden=!state.image;$('#character-change').disabled=state.working;
  for(const prefix of ['character','motion']){
    $(`#${prefix}-choose`).disabled=state.working;
    $(`#${prefix}-remove`).disabled=state.working;
    $(`#${prefix}-input`).disabled=state.working;
  }
  $$('input[name=duration],input[name=resolution],#background').forEach(el=>el.disabled=state.working);
  if(state.video){const duration=Math.min(Number($('input[name=duration]:checked').value),state.videoDuration);$('#motion-hint').textContent=`${state.videoDuration.toFixed(1)} sec reference · animates the first ${duration.toFixed(duration%1?1:0)} seconds`;}
}
function uncertainRigJoints(rig){return new Set((rig?.quality?.uncertainJoints||[]).map(joint=>joint.index<=10?0:joint.index));}
function rigStatus(message,kind=''){
  const status=$('#rig-status');status.textContent=message;status.dataset.state=kind;
}
async function detectCharacter(version=state.imageVersion){
  if(!state.image||state.working)return;
  state.rigCancel?.abort();
  const controller=new AbortController(),sourceUrl=state.imageUrl;
  state.rigCancel=controller;state.rigging=true;state.rigError=null;
  rigStatus('Finding the character’s joints…','loading');updateReadiness();
  const current=()=>version===state.imageVersion&&!controller.signal.aborted;
  const task=state.rigQueue.catch(()=>{}).then(async()=>{
    if(!current())return;
    const image=new Image();image.src=sourceUrl;await image.decode();
    if(!current())return;
    await $('#character-image').decode();
    if(!current())return;
    const result=await engine.rigImage(image,{signal:controller.signal,onProgress:({message})=>{if(current()&&message)rigStatus(message,'loading');}});
    if(!current())return;
    state.rig=result;state.detectedRig=result;
    const count=uncertainRigJoints(result).size;
    rigStatus(result.quality?.needsReview?`Pose found. Review ${count?count+' uncertain joints':'the joint positions'} in Adjust joints.`:'Joints detected automatically.',result.quality?.needsReview?'review':'ready');
  });
  state.rigQueue=task;
  try{await task;}catch(error){
    if(!current()||error.name==='AbortError')return;
    state.rigError=error;
    rigStatus(state.rig?'Detection could not finish. Your previous joints are still available.':error.code==='POSE_NOT_FOUND'?'No clear pose found. Use Adjust joints to place them manually.':error.message||'Detection could not finish. Try Detect again.','error');
  }finally{
    if(state.rigCancel===controller){state.rigging=false;state.rigCancel=null;updateReadiness();}
  }
}
function clearUpload(kind){if(state.working)return;if(kind==='video'){state.videoImport?.abort();state.videoImport=null;state.videoInfo=null;state.videoDispose?.();state.videoDispose=null;$('#video-import-status').textContent='';}state[`${kind}Version`]++;state[`${kind}RequestVersion`]++;const prefix=kind==='image'?'character':'motion';state[kind]=null;if(state[`${kind}Url`])URL.revokeObjectURL(state[`${kind}Url`]);state[`${kind}Url`]=null;$(`#${prefix}-input`).value='';$(`#${prefix}-idle`).hidden=false;$(`#${prefix}-preview`).hidden=true;$(`#${prefix}-drop`).classList.remove('has-file');if(kind==='image'){state.rigCancel?.abort();state.rigCancel=null;state.rigging=false;$('#character-image').removeAttribute('src');state.rig=null;state.detectedRig=null;state.rigError=null;rigStatus('Joints are detected when you add an image.');}else{$('#motion-video').pause();$('#motion-video').removeAttribute('src');$('#motion-video').load();state.videoDuration=0;avatarStudio?.resetMotion();$('#motion-hint').textContent='Use a clip with one person clearly in frame.';}setFormError();resetStage();updateReadiness();}
function readImage(url){
  return new Promise((resolve,reject)=>{
    const image=new Image();
    const timer=setTimeout(()=>finish(new Error('This image took too long to load. Try another file.')),15000);
    function finish(error){clearTimeout(timer);image.onload=image.onerror=null;error?reject(error):resolve({width:image.naturalWidth,height:image.naturalHeight});}
    image.onload=()=>finish();image.onerror=()=>finish(new Error('This image could not be decoded. Try another PNG, JPG or WebP.'));image.src=url;
  });
}
async function acceptFile(kind,file){
  if(!file||state.working)return;
  const isImage=kind==='image',prefix=isImage?'character':'motion',maxSize=isImage?20:100;
  const valid=isImage?/\.(png|jpe?g|webp)$/i.test(file.name)&&(!file.type||['image/png','image/jpeg','image/webp'].includes(file.type)):isVideoFile(file);
  if(!valid){setFormError(isImage?'Choose a PNG, JPG or WebP image.':'Choose a video file, such as MP4, MOV, MKV, AVI, WebM or HEVC.');return;}
  if(file.size>maxSize*1024*1024){setFormError(`Choose a file under ${maxSize} MB.`);return;}
  if(!file.size){setFormError('That file is empty. Choose another file.');return;}
  const requestVersion=++state[`${kind}RequestVersion`],controller=isImage?null:new AbortController();
  const current=()=>requestVersion===state[`${kind}RequestVersion`]&&!controller?.signal.aborted;
  if(controller){state.videoImport?.abort();state.videoImport=controller;$('#video-import-status').textContent='Checking video…';}
  let url,imported,committed=false;
  state.pendingFiles++;setFormError();updateReadiness();
  try{
    let metadata;
    if(isImage){url=URL.createObjectURL(file);metadata=await readImage(url);}
    else{
      imported=await importVideo(file,{signal:controller.signal,onProgress:progress=>{if(current())$('#video-import-status').textContent=progress.message||'Preparing video…';}});
      url=imported.url;metadata=imported;
    }
    if(!current()||state.working)return;
    if(!metadata.width||!metadata.height)throw new Error('This file has no readable frames.');
    if(!isImage&&(!Number.isFinite(metadata.duration)||metadata.duration<.5))throw new Error('Choose a motion clip at least half a second long.');
    const version=++state[`${kind}Version`];
    if(isImage){state.rigCancel?.abort();state.rigging=false;state.rig=null;state.detectedRig=null;state.rigError=null;}
    if(!isImage&&state.videoDispose)state.videoDispose();else if(state[`${kind}Url`])URL.revokeObjectURL(state[`${kind}Url`]);
    state[kind]=file;state[`${kind}Url`]=url;committed=true;
    if(isImage)$('#character-image').src=url;
    else{
      state.videoDuration=metadata.duration;state.videoInfo=metadata;state.videoDispose=imported.dispose;
      avatarStudio?.resetMotion();
      $('#motion-video').src=url;
      $('#video-import-status').textContent=metadata.converted?'Converted on this device for editing (up to 10 seconds).'+(metadata.timingAssumed?' Raw stream timing may be estimated.':''):'Video ready.';
    }
    $(`#${prefix}-idle`).hidden=true;$(`#${prefix}-preview`).hidden=false;$(`#${prefix}-drop`).classList.add('has-file');$(`#${prefix}-name`).textContent=file.name;
    setFormError();resetStage();updateReadiness();if(isImage)await detectCharacter(version);
  }catch(error){
    if(current())setFormError(error.message);
    if(controller&&state.videoImport===controller)$('#video-import-status').textContent=error.name==='AbortError'?'Import cancelled.':state.video?'Import failed. Your previous video is still available.':'Video could not be imported.';
  }finally{
    if(!committed){if(imported)imported.dispose();else if(url)URL.revokeObjectURL(url);}
    if(state.videoImport===controller)state.videoImport=null;
    state.pendingFiles--;updateReadiness();
  }
}
function wireUpload(kind){const prefix=kind==='image'?'character':'motion';const input=$(`#${prefix}-input`);const drop=$(`#${prefix}-drop`);$(`#${prefix}-choose`).addEventListener('click',()=>input.click());input.addEventListener('change',()=>{const file=input.files[0];input.value='';acceptFile(kind,file);});$(`#${prefix}-remove`).addEventListener('click',()=>clearUpload(kind));let depth=0;drop.addEventListener('dragenter',event=>{event.preventDefault();if(!state.working){depth++;drop.classList.add('dragging');}});drop.addEventListener('dragover',event=>{event.preventDefault();event.dataTransfer.dropEffect=state.working?'none':'copy';});drop.addEventListener('dragleave',event=>{event.preventDefault();if(--depth<=0){depth=0;drop.classList.remove('dragging');}});drop.addEventListener('drop',event=>{event.preventDefault();depth=0;drop.classList.remove('dragging');if(event.dataTransfer.files.length>1)showToast('Using the first file. Add one file at a time.');acceptFile(kind,event.dataTransfer.files[0]);});}
function updateProgress({phase,progress,message}){if(!state.working)return;const phases={loading:10,rigging:20,tracking:30,exporting:65,complete:100};let overall=phase==='tracking'?30+progress*35:phase==='exporting'?65+progress*35:phases[phase]||10;$('#job-progress').style.width=`${overall}%`;$('#job-state-description').textContent=message||'Processing on this device…';$('#job-state-eyebrow').textContent='';const labels={loading:'Loading pose model',rigging:'Detecting joints',tracking:'Tracking motion',exporting:'Exporting video',complete:'Video ready'};$('#job-state-title').textContent=labels[phase]||'Processing';}
function beginStage(){$('#empty-stage').hidden=true;$('#result-stage').hidden=true;$('#job-state').hidden=false;$('#job-state').classList.remove('error');$('#cancel-job').hidden=false;$('#cancel-job').disabled=false;$('#cancel-job').textContent='Cancel';$('#download-output').disabled=true;$('#output-heading').textContent='Preview';$('#job-progress').style.width='0%';$('#output-caption span:last-child').textContent='Processing on your device';$('#result-video').pause();updateProgress({phase:'loading',progress:0,message:'Loading the pose model in your browser…'});}
function renderResult(job){state.activeJob=job;$('#empty-stage').hidden=true;$('#job-state').hidden=true;$('#result-stage').hidden=false;$('#result-video').src=job.url;$('#result-video').load();$('#download-output').disabled=false;$('#output-heading').textContent="Preview";$('#preview-format').textContent=(job.mimeType||job.blob?.type||'').includes('mp4')?'MP4':'WebM';$('#output-caption span:last-child').textContent=`${job.width} × ${job.height} · ${Number(job.duration).toFixed(1)} sec · silent`;}
function errorStage(message,cancelled=false){$('#empty-stage').hidden=true;$('#result-stage').hidden=true;$('#job-state').hidden=false;$('#job-state').classList.add('error');$('#job-state-eyebrow').textContent='';$('#job-state-title').textContent=cancelled?'Cancelled':'Could not create video';$('#job-state-description').textContent=message;$('#cancel-job').hidden=true;$('#output-heading').textContent='Preview';$('#download-output').disabled=true;}
function resetStage(){if(state.working)return;$('#preview-format').textContent='MP4';state.activeJob=null;$('#result-video').pause();$('#result-video').removeAttribute('src');$('#result-video').load();$('#empty-stage').hidden=false;$('#job-state').hidden=true;$('#result-stage').hidden=true;$('#download-output').disabled=true;$('#output-heading').textContent='Preview';$('#output-caption span:last-child').textContent='No watermark';updateReadiness();}
function icon(name){const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.classList.add('icon');svg.setAttribute('aria-hidden','true');const use=document.createElementNS('http://www.w3.org/2000/svg','use');use.setAttribute('href',`#i-${name}`);svg.append(use);return svg;}
function downloadJob(job){const a=document.createElement('a');a.href=job.url;a.download=`flowmotion-${job.id}.${(job.mimeType||job.blob?.type||'').includes('mp4')?'mp4':'webm'}`;document.body.append(a);a.click();a.remove();}
function renderLibrary(){const grid=$('#library-grid');grid.replaceChildren();$('#job-count').textContent=String(state.jobs.length);$('#library-count').textContent=String(state.jobs.length);$('#library-count').hidden=!state.jobs.length;$('#library-empty').hidden=Boolean(state.jobs.length);for(const job of [...state.jobs].sort((a,b)=>new Date(b.createdAt)-new Date(a.createdAt))){const card=document.createElement('article');card.className='library-card';const media=document.createElement('div');media.className='library-media';const video=document.createElement('video');video.src=job.url;video.controls=true;video.preload='metadata';video.playsInline=true;media.append(video);const badge=document.createElement('span');badge.className='library-status';badge.textContent='Saved locally';media.append(badge);const content=document.createElement('div');content.className='library-card-content';const name=document.createElement('h3');name.textContent=job.name;const date=document.createElement('time');date.dateTime=job.createdAt;date.textContent=new Date(job.createdAt).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});const footer=document.createElement('div');footer.className='library-card-footer';const meta=document.createElement('span');meta.textContent=`${(job.mimeType||job.blob?.type||'').includes('mp4')?'MP4':'WebM'} · ${job.width} × ${job.height} · ${Number(job.duration).toFixed(1)}s`;const download=document.createElement('button');download.type='button';download.className='text-button';download.append(icon('download'),document.createTextNode('Download'));download.addEventListener('click',()=>downloadJob(job));const remove=document.createElement('button');remove.type='button';remove.className='icon-button';remove.setAttribute('aria-label',`Delete ${job.name} from library`);remove.title='Remove from this browser';remove.append(icon('close'));remove.addEventListener('click',async()=>{if(!confirm('Delete this video from the library? Download a copy first if you want to keep it.'))return;try{await storage('delete',job.id);}catch(error){showToast('Could not update browser storage. This video was removed from this session.',true);}state.jobs=state.jobs.filter(item=>item.id!==job.id);if(state.activeJob?.id===job.id)resetStage();URL.revokeObjectURL(job.url);renderLibrary();});footer.append(meta,download,remove);content.append(name,date,footer);card.append(media,content);grid.append(card);}}
async function loadJobs(){try{const jobs=await storage('getAll');for(const job of jobs){if(!state.jobs.some(existing=>existing.id===job.id))state.jobs.push({...job,url:URL.createObjectURL(job.blob)});}$('#library-error').hidden=true;renderLibrary();}catch(error){$('#library-error').textContent='Browser storage is unavailable. Download your videos before closing this tab.';$('#library-error').hidden=false;}}
const joints=[[0,'Face'],[11,'Left shoulder'],[13,'Left elbow'],[15,'Left wrist'],[12,'Right shoulder'],[14,'Right elbow'],[16,'Right wrist'],[23,'Left hip'],[25,'Left knee'],[27,'Left ankle'],[24,'Right hip'],[26,'Right knee'],[28,'Right ankle']];
const bones=[[0,11],[0,12],[11,12],[11,13],[13,15],[12,14],[14,16],[11,23],[12,24],[23,24],[23,25],[25,27],[24,26],[26,28]];
for(const[index,label]of joints){const option=document.createElement('option');option.value=String(index);option.textContent=label;$('#joint-select').append(option);}
function openRig(message){if(!state.image||state.working||state.rigging||state.pendingFiles)return;const landmarks=state.rig?.landmarks||defaultRig();state.rigDraft=landmarks.map(point=>({...point}));state.selectedJoint=0;$('#rig-instructions').textContent=message||(state.rig?'Adjust the detected joints. Amber points have lower confidence.':'No pose was detected. Place each point on its joint, then save. The center point marks the face.');const canvas=$('#rig-canvas');const image=$('#character-image');const scale=Math.min(1,700/image.naturalWidth,850/image.naturalHeight);canvas.width=Math.round(image.naturalWidth*scale);canvas.height=Math.round(image.naturalHeight*scale);canvas.tabIndex=0;$('#rig-dialog').showModal();syncJoint();drawRig();}
function drawRig(){const canvas=$('#rig-canvas'),ctx=canvas.getContext('2d'),points=state.rigDraft;if(!points)return;ctx.clearRect(0,0,canvas.width,canvas.height);ctx.drawImage($('#character-image'),0,0,canvas.width,canvas.height);ctx.fillStyle='#00000030';ctx.fillRect(0,0,canvas.width,canvas.height);const scale=Math.max(canvas.width,canvas.height)/600;ctx.lineWidth=Math.max(2,3*scale);ctx.strokeStyle='#d8d8d4bb';ctx.shadowColor='#0009';ctx.shadowBlur=5;for(const[a,b]of bones){ctx.beginPath();ctx.moveTo(points[a].x*canvas.width,points[a].y*canvas.height);ctx.lineTo(points[b].x*canvas.width,points[b].y*canvas.height);ctx.stroke();}for(const[index]of joints){const point=points[index];ctx.beginPath();ctx.arc(point.x*canvas.width,point.y*canvas.height,(index===state.selectedJoint?10:7)*Math.max(.6,scale),0,Math.PI*2);const uncertain=uncertainRigJoints(state.rig).has(index)&&!state.rig?.manual;ctx.fillStyle=uncertain?'#dfbc77':index===0?'#f2f2ed':index%2?'#d8d8d4':'#b8d4bd';ctx.fill();ctx.lineWidth=index===state.selectedJoint?3:1.5;ctx.strokeStyle=index===state.selectedJoint?'#ffffff':'#151515';ctx.stroke();}ctx.shadowBlur=0;}
function syncJoint(){$('#joint-select').value=String(state.selectedJoint);const point=state.rigDraft[state.selectedJoint];$('#joint-x').value=String(point.x*100);$('#joint-y').value=String(point.y*100);}
function moveJoint(x,y){const point=state.rigDraft[state.selectedJoint];const nx=Math.max(0,Math.min(1,x)),ny=Math.max(0,Math.min(1,y)),dx=nx-point.x,dy=ny-point.y;const linked=state.selectedJoint===0?[1,2,3,4,5,6,7,8,9,10]:state.selectedJoint===15?[17,19,21]:state.selectedJoint===16?[18,20,22]:state.selectedJoint===27?[29,31]:state.selectedJoint===28?[30,32]:[];for(const index of linked){state.rigDraft[index].x+=dx;state.rigDraft[index].y+=dy;}point.x=nx;point.y=ny;point.visibility=1;syncJoint();drawRig();}
let dragging=false;
$('#rig-canvas').addEventListener('pointerdown',event=>{const rect=event.currentTarget.getBoundingClientRect(),x=(event.clientX-rect.left)/rect.width,y=(event.clientY-rect.top)/rect.height;let best=Infinity;for(const[index]of joints){const p=state.rigDraft[index];const distance=Math.hypot((p.x-x)*rect.width,(p.y-y)*rect.height);if(distance<best){best=distance;state.selectedJoint=index;}}dragging=true;event.currentTarget.setPointerCapture(event.pointerId);moveJoint(x,y);});
$('#rig-canvas').addEventListener('pointermove',event=>{if(!dragging)return;const rect=event.currentTarget.getBoundingClientRect();moveJoint((event.clientX-rect.left)/rect.width,(event.clientY-rect.top)/rect.height);});
for(const type of ['pointerup','pointercancel'])$('#rig-canvas').addEventListener(type,()=>{dragging=false;});
$('#rig-canvas').addEventListener('keydown',event=>{const directions={ArrowLeft:[-.005,0],ArrowRight:[.005,0],ArrowUp:[0,-.005],ArrowDown:[0,.005]};const delta=directions[event.key];if(!delta)return;event.preventDefault();const p=state.rigDraft[state.selectedJoint];moveJoint(p.x+delta[0]*(event.shiftKey?5:1),p.y+delta[1]*(event.shiftKey?5:1));});
$('#joint-select').addEventListener('change',()=>{state.selectedJoint=Number($('#joint-select').value);syncJoint();drawRig();});
for(const axis of ['x','y'])$(`#joint-${axis}`).addEventListener('input',()=>{const p=state.rigDraft[state.selectedJoint];moveJoint(axis==='x'?Number($('#joint-x').value)/100:p.x,axis==='y'?Number($('#joint-y').value)/100:p.y);});
$('#detect-rig').addEventListener('click',()=>detectCharacter());$('#adjust-rig').addEventListener('click',()=>openRig());$('#close-rig').addEventListener('click',()=>$('#rig-dialog').close());$('#reset-rig').addEventListener('click',()=>{state.rigDraft=(state.detectedRig?.landmarks||defaultRig()).map(point=>({...point}));syncJoint();drawRig();});$('#save-rig').addEventListener('click',()=>{state.rig={...state.rig,landmarks:state.rigDraft.map(p=>({...p})),manual:true};$('#rig-dialog').close();setFormError();rigStatus('Joint adjustments saved.','ready');updateReadiness();showToast('Joints saved.');});
$('#creation-form').addEventListener('submit',async event=>{
  event.preventDefault();
  if($('#generate-button').disabled)return;
  const avatarMode=avatarStudio.mode==='avatar';
  state.working=true;state.cancel=new AbortController();
  setFormError();updateReadiness();beginStage();
  let needsRig=false;
  try{
    // An image detector already in flight owns the same processor until it settles.
    await state.rigQueue.catch(()=>{});
    await engine.load();
    state.cancel.signal.throwIfAborted();
    if(!avatarMode&&!state.rig){
      if(state.rigError&&state.rigError.code!=='POSE_NOT_FOUND')throw state.rigError;
      needsRig=true;throw new Error('Place the character’s joints in Adjust joints, then animate again.');
    }
    const duration=Math.min(Number($('input[name=duration]:checked').value),state.videoDuration);
    const requestedHeight=Number($('input[name=resolution]:checked').value);
    const video=$('#motion-video');
    const track=await engine.traceVideo(video,{duration,fps:12,signal:state.cancel.signal,onProgress:updateProgress});
    const ratio=video.videoWidth/video.videoHeight;
    if(!Number.isFinite(ratio)||ratio<=0)throw new Error('The reference video has no readable dimensions. Choose another clip.');
    const outputScale=Math.min(1,1280/(requestedHeight*ratio));
    const height=Math.max(2,Math.round(requestedHeight*outputScale/2)*2);
    const width=Math.max(2,Math.round(requestedHeight*ratio*outputScale/2)*2);
    state.cancel.signal.throwIfAborted();
    const options={video,track,width,height,background:$('#background').value,onProgress:updateProgress,signal:state.cancel.signal};
    const result=avatarMode?await avatarStudio.exportVideo(options):await engine.exportVideo({image:$('#character-image'),rig:state.rig,...options});
    const name=(avatarMode?avatarStudio.name:state.image.name).replace(/\.[^.]+$/,'');
    const job={id:crypto.randomUUID(),name,createdAt:new Date().toISOString(),...result,width:result.width??width,height:result.height??height,duration:result.duration??duration};
    state.jobs.unshift(job);renderResult(job);renderLibrary();
    try{const{url,...saved}=job;await storage('put',saved);showToast('Video saved in this browser.');}
    catch(error){showToast('Video ready. Browser storage is unavailable. Download a copy.',true);}
    if(window.innerWidth<=720)$('#preview-stage').scrollIntoView({block:'center',behavior:'smooth'});
  }catch(error){
    const cancelled=state.cancel.signal.aborted||error.name==='AbortError';
    const message=cancelled?'Cancelled. Your source files are unchanged.':error.message;
    errorStage(message,cancelled);if(!cancelled)setFormError(message);
  }finally{
    state.working=false;state.cancel=null;updateReadiness();
    if(needsRig)openRig('No pose was detected. Place each point on its joint, then select Save joints.');
  }
});
$('#cancel-import').addEventListener('click',()=>{state.videoImport?.abort();$('#video-import-status').textContent='Cancelling import…';});
$('#motion-change').addEventListener('click',()=>$('#motion-input').click());
$('#character-change').addEventListener('click',()=>$('#character-input').click());
$('#motion-input').accept=VIDEO_ACCEPT;
$('#cancel-job').addEventListener('click',()=>{state.cancel?.abort();$('#cancel-job').disabled=true;$('#cancel-job').textContent='Cancelling…';$('#job-state-description').textContent='Stopping after the current operation…';});
$('#download-output').addEventListener('click',()=>{if(state.activeJob)downloadJob(state.activeJob);});
$$('input[name=duration],input[name=resolution]').forEach(input=>input.addEventListener('change',updateReadiness));
$('#background').addEventListener('change',()=>{$('#background-hint').textContent=$('#background').value==='reference'?'Original video remains visible · silent export':'Silent MP4 · H.264';});
$$('.nav-item').forEach(button=>button.addEventListener('click',()=>showView(button.dataset.view)));$$('[data-go-engine]').forEach(button=>button.addEventListener('click',()=>showView('engine')));$('#engine-status').addEventListener('click',()=>showView('engine'));$('#refresh-library').addEventListener('click',loadJobs);for(const id of ['#new-creation','#library-create','#about-create'])$(id).addEventListener('click',()=>{resetStage();showView('studio');});
window.addEventListener('hashchange',()=>showView(location.hash.slice(1),false));
window.addEventListener('beforeunload',event=>{if(state.working){event.preventDefault();event.returnValue='';}});
document.addEventListener('dragover',event=>{if(event.dataTransfer?.types.includes('Files'))event.preventDefault();});document.addEventListener('drop',event=>{if(event.dataTransfer?.types.includes('Files'))event.preventDefault();});
function detectAvatarImage(image,options={}){
  const task=state.rigQueue.catch(()=>{}).then(()=>{options.signal?.throwIfAborted();return engine.rigImage(image,options);});
  state.rigQueue=task;
  return task;
}
avatarStudio=createAvatarStudio({engine,detectImage:detectAvatarImage,onChange:change=>{setFormError();if(change.outputChanged!==false)resetStage();updateReadiness();},onError:message=>setFormError(message?.message||String(message)),onProgress:updateProgress});
$('#engine-status-text').textContent='Runs locally';$('#engine-status .status-dot').className='status-dot ready';wireUpload('image');wireUpload('video');showView(location.hash.slice(1)||'studio',false);updateReadiness();loadJobs();
