import * as vscode from 'vscode';
import { t } from './localization';
import { record } from './model';

function escapeHtml(value: unknown) {
    return String(value).replace(
        /[&<>"']/g,
        (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!,
    );
}

export async function showPointPicker(title: string, count: number): Promise<{ x: number; y: number }[] | null> {
    title = t(title);
    const panel = vscode.window.createWebviewPanel('cadcam.pointPicker', title, vscode.ViewColumn.Active, {
        enableScripts: true,
    });
    const nonce = [...crypto.getRandomValues(new Uint8Array(16))]
        .map((value) => value.toString(16).padStart(2, '0'))
        .join('');
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${panel.webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>html,body{height:100%;margin:0}body{overflow:hidden;background:var(--vscode-editor-background);color:var(--vscode-foreground);font-family:var(--vscode-font-family)}#sheet{display:block;width:100%;height:100%;cursor:crosshair}header{position:absolute;left:12px;right:12px;top:10px;display:flex;gap:8px;align-items:center;padding:8px;background:var(--vscode-editorWidget-background);border:1px solid var(--vscode-widget-border,var(--vscode-panel-border));border-radius:6px}input{width:9ch}button.primary{background:var(--vscode-button-background);color:var(--vscode-button-foreground)}</style>
</head><body><canvas id="sheet"></canvas><header><strong>${escapeHtml(title)}</strong><span id="count"></span><input id="x" type="number" step="any" placeholder="X" required aria-label="X"><input id="y" type="number" step="any" placeholder="Y" required aria-label="Y"><button id="add">${t('Add point')}</button><button id="finish" class="primary" disabled>${t('Finish')}</button><button id="cancel">${t('Cancel')}</button></header>
<script nonce="${nonce}">const vscode=acquireVsCodeApi(),canvas=document.getElementById('sheet'),ctx=canvas.getContext('2d'),points=[],max=${count};const scale=4;
function resize(){const r=canvas.getBoundingClientRect(),d=devicePixelRatio||1;canvas.width=r.width*d;canvas.height=r.height*d;ctx.setTransform(d,0,0,d,0,0);draw()}function world(event){const r=canvas.getBoundingClientRect();return{x:(event.clientX-r.left-r.width/2)/scale,y:-(event.clientY-r.top-r.height/2)/scale}}
function draw(){const r=canvas.getBoundingClientRect(),w=r.width,h=r.height;ctx.clearRect(0,0,w,h);ctx.strokeStyle=getComputedStyle(document.body).getPropertyValue('--vscode-panel-border')||'#555';ctx.lineWidth=1;ctx.beginPath();for(let x=w/2% (10*scale);x<w;x+=10*scale){ctx.moveTo(x,0);ctx.lineTo(x,h)}for(let y=h/2%(10*scale);y<h;y+=10*scale){ctx.moveTo(0,y);ctx.lineTo(w,y)}ctx.stroke();ctx.strokeStyle=getComputedStyle(document.body).getPropertyValue('--vscode-focusBorder')||'#0a84ff';ctx.beginPath();ctx.moveTo(0,h/2);ctx.lineTo(w,h/2);ctx.moveTo(w/2,0);ctx.lineTo(w/2,h);ctx.stroke();ctx.fillStyle=getComputedStyle(document.body).getPropertyValue('--vscode-charts-orange')||'#f90';if(points.length>1){ctx.beginPath();for(const [i,p] of points.entries()){const px=w/2+p.x*scale,py=h/2-p.y*scale;i?ctx.lineTo(px,py):ctx.moveTo(px,py)}ctx.strokeStyle=ctx.fillStyle;ctx.lineWidth=2;ctx.stroke()}for(const p of points){ctx.beginPath();ctx.arc(w/2+p.x*scale,h/2-p.y*scale,4,0,Math.PI*2);ctx.fill()}}
const counter=document.getElementById('count'),confirm=document.getElementById('finish'),x=document.getElementById('x'),y=document.getElementById('y');
function update(){counter.textContent=max?points.length+' / '+max:String(points.length);confirm.disabled=max?points.length!==max:points.length<2}
function add(p){if(max&&points.length>=max)return;points.push(p);update();draw();if(max&&points.length>=max)vscode.postMessage({type:'done',points})}
function addInput(){if(Number.isFinite(x.valueAsNumber)&&Number.isFinite(y.valueAsNumber))add({x:x.valueAsNumber,y:y.valueAsNumber});else (x.value ? y : x).reportValidity()}
function cancel(){vscode.postMessage({type:'cancel'})}
canvas.addEventListener('click',e=>add(world(e)));
document.getElementById('add').addEventListener('click',addInput);
confirm.addEventListener('click',()=>vscode.postMessage({type:'done',points}));
document.getElementById('cancel').addEventListener('click',cancel);
addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();cancel()}else if(e.key==='Enter'&&(e.target===x||e.target===y)){e.preventDefault();addInput()}});
addEventListener('resize',resize);update();resize();</script></body></html>`;
    return new Promise((resolve) => {
        let settled = false;
        const finish = (value: { x: number; y: number }[] | null, close = true) => {
            if (settled) return;
            settled = true;
            subscription.dispose();
            if (close) panel.dispose();
            resolve(value);
        };
        const subscription = panel.webview.onDidReceiveMessage((request: unknown) => {
            if (!record(request)) return;
            if (request.type === 'cancel') finish(null);
            if (request.type === 'done' && Array.isArray(request.points)) {
                const points = request.points.filter(
                    (point): point is { x: number; y: number } =>
                        record(point) && Number.isFinite(point.x) && Number.isFinite(point.y),
                );
                if (
                    (count > 0 ? request.points.length === count : request.points.length >= 2) &&
                    points.length === request.points.length
                ) {
                    finish(points);
                }
            }
        });
        panel.onDidDispose(() => finish(null, false));
        panel.webview.html = html;
    });
}
