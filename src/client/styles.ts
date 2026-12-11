import { fullCalendarStyles } from './fullcalendar-styles.ts'

const STYLE_ID = 'may-dsh-orchestrator-style'
const CSS = `
.dsho-settings{display:grid;gap:14px;max-width:800px;margin:4px 0;container-type:inline-size;color:var(--dsw-alias-label-primary,light-dark(#24262b,#f0f0f2));--ds-settings-surface:var(--dsw-alias-bg-layer-2,light-dark(#fff,#232326));--ds-settings-input:var(--dsw-alias-bg-layer-1,light-dark(#fafafd,#1b1b1e));--ds-settings-line:var(--dsw-alias-border-l2,light-dark(#e4e5ea,#3b3b41));--ds-settings-muted:var(--dsw-alias-label-secondary,light-dark(#616571,#b4b7c2));--ds-settings-accent:light-dark(#315dc2,#92b4ff)}
.dsho-settings-section{display:grid;gap:12px;min-width:0;margin:0;padding:16px;border:1px solid var(--ds-settings-line);border-radius:12px;background:var(--ds-settings-surface)}
.dsho-settings-heading{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}
.dsho-settings-heading h3{font-size:15px;line-height:1.4;font-weight:650;margin:0}
.dsho-settings p{font-size:12px;line-height:1.5;margin:0;color:var(--ds-settings-muted)}
.dsho-settings-heading p{margin-top:4px}
.dsho-settings-button{font:inherit;font-size:12px;font-weight:550;white-space:nowrap;cursor:pointer;border:1px solid var(--ds-settings-line);border-radius:7px;color:inherit;background:var(--ds-settings-input);padding:5px 10px}
.dsho-settings-button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,light-dark(#eef0f6,#34343b))}
.dsho-settings-button:disabled{opacity:.55;cursor:default}
.dsho-settings-general{display:grid;gap:14px}
.dsho-settings-actions{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:6px}
.dsho-settings-save:not(:disabled){background:light-dark(#243b6c,#bed0fb);border-color:transparent;color:light-dark(#fff,#1a294e)}
.dsho-settings-save:hover:not(:disabled){background:light-dark(#2d4b89,#d3dfff)}
.dsho-capability-modules{gap:8px;border:0;background:var(--ds-settings-input);--dsho-module-group:light-dark(#f2f3f5,#2a2b30);--dsho-module-control-line:light-dark(#c6ccd7,#596173);--dsho-module-selected:light-dark(#e8eefd,#344565)}
.dsho-capability-modules .dsho-settings-heading{align-items:center;margin-bottom:2px}
.dsho-module{min-width:0;margin:0;padding:0;border:1px solid var(--ds-settings-line);border-radius:10px;background:var(--ds-settings-surface)}
.dsho-module-row,.dsho-module-actions,.dsho-module-target-bar,.dsho-module-field-head,.dsho-module-picker-footer{display:flex;align-items:center;gap:6px}
.dsho-module-row{flex-wrap:wrap;gap:8px 12px;padding:10px 12px}
.dsho-module-name{flex:1 1 168px;min-width:0;overflow-wrap:anywhere}
.dsho-module-name strong{font-size:13px;font-weight:650}
.dsho-module-actions,.dsho-module-meta{display:flex;align-items:center;flex-wrap:wrap;gap:3px 10px;font-size:12px}
.dsho-module-quiet{border-color:transparent;background:transparent}
.dsho-module-status{color:light-dark(#794910,#eeb374);white-space:nowrap}
.dsho-module-confirm,.dsho-module-toggle{color:var(--ds-settings-muted);font-size:12px}
.dsho-module-editor:not([hidden]){display:grid;gap:8px;padding:0 12px 10px}
.dsho-module-details,.dsho-module-target{min-width:0;border-radius:8px;background:var(--dsho-module-group);padding:8px 10px}
.dsho-module-details summary{font-size:12px;font-weight:550;color:var(--ds-settings-muted);cursor:pointer}
.dsho-module-details[open] summary{margin-bottom:7px}
.dsho-module-target-bar,.dsho-module-field-head,.dsho-module-picker-footer{flex-wrap:wrap;justify-content:space-between}
.dsho-module-target-bar{margin-bottom:8px}
.dsho-module-tabs{display:inline-grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:2px;padding:2px;border:1px solid var(--dsho-module-control-line);border-radius:8px;background:var(--ds-settings-surface)}
.dsho-module-tabs button{min-width:68px;border-color:transparent;background:transparent;color:var(--ds-settings-muted)}
.dsho-module-tabs [aria-selected=true],.dsho-module-tabs [aria-selected=true]:hover{background:var(--dsho-module-selected);color:var(--ds-settings-accent)}
.dsho-module-toggle{display:flex;align-items:center;gap:5px}
.dsho-module-footer{align-items:center}
.dsho-module-picker{display:grid;gap:4px;min-width:0}
.dsho-module-disclosure{display:inline-flex;align-items:center;gap:6px}
.dsho-module-disclosure::after{content:"";width:5px;height:5px;border-right:1px solid currentColor;border-bottom:1px solid currentColor;transform:translateY(-1px) rotate(45deg)}
.dsho-module-disclosure[aria-expanded=true]::after{transform:translateY(1px) rotate(225deg)}
.dsho-module-picker-trigger{background:var(--ds-settings-surface);border-color:var(--dsho-module-control-line);padding:4px 8px}
.dsho-module-picker-trigger[aria-expanded=true]{background:var(--dsho-module-selected);border-color:var(--ds-settings-accent);color:var(--ds-settings-accent)}
.dsho-module-picker-panel{min-width:0;padding:8px;border:1px solid var(--dsho-module-control-line);border-radius:8px;background:var(--ds-settings-surface)}
.dsho-module-picker-list{display:grid;gap:2px;max-height:134px;overflow:auto;margin:6px 0}
.dsho-settings-grid .dsho-module-picker-list label{display:flex;align-items:center;gap:8px;min-height:32px;box-sizing:border-box;padding:4px 6px;border-radius:5px;overflow-wrap:anywhere;cursor:pointer;font:12px/1.4 ui-monospace,monospace}
.dsho-module-picker-list label:hover{background:var(--dsho-module-group)}
.dsho-module-picker-list label:has(:checked){background:var(--dsho-module-selected)}
.dsho-module-picker-list input[type=checkbox]{flex:none;width:14px;height:14px;margin:0;padding:0;accent-color:var(--ds-settings-accent)}
.dsho-module-picker-list p{padding:5px}
.dsho-module-picker-footer{padding-top:7px;border-top:1px solid var(--ds-settings-line)}
@media(pointer:coarse){
  .dsho-module :is(.dsho-settings-button,.dsho-module-toggle,.dsho-module-picker-list label){min-height:44px}
  .dsho-module-picker-list{max-height:136px}
}
.dsho-module-fields.dsho-settings-grid{align-items:start;gap:7px 10px}
.dsho-module-fields.dsho-settings-grid textarea{box-sizing:border-box;min-height:48px;padding:5px 7px}
.dsho-module-context{grid-column:1/-1}
.dsho-settings-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;width:100%}
.dsho-settings-grid label{display:grid;grid-template-columns:auto 1fr;gap:5px;align-items:center;min-width:0;font-size:12px;font-weight:550}
.dsho-settings-grid small{color:var(--ds-settings-muted);font-size:11px;font-weight:400}
.dsho-settings-grid :is(input,textarea,select){grid-column:1/-1;box-sizing:border-box;width:100%;min-width:0;font:inherit;font-size:13px;font-weight:400;color:inherit;border:1px solid var(--ds-settings-line);border-radius:7px;background:var(--ds-settings-input);padding:7px 9px}
.dsho-settings-grid textarea{resize:vertical;min-height:66px;font-family:ui-monospace,monospace;line-height:1.5}
.dsho-settings :is(input,textarea,select,button):focus-visible{outline:2px solid var(--ds-settings-accent);outline-offset:2px}
.dsho-settings .dsho-settings-error{color:var(--dsw-alias-state-error-label,light-dark(#b52e28,#ff9a91));overflow-wrap:anywhere}
.dsho-settings .dsho-module-feedback{padding:0 12px 10px}
.dsho-settings .dsho-module-empty{background:var(--ds-settings-input);border-radius:8px;padding:11px 12px}
.dsho-settings-notifications{display:grid;gap:0}
.dsho-settings-notifications>div{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 0;font-size:13px}
.dsho-settings-notifications>div+div{border-top:1px solid var(--ds-settings-line)}
.dsho-settings,.dsho-settings-section,.dsho-settings-general,.dsho-module-editor{grid-template-columns:minmax(0,1fr)}
@container(max-width:500px){
  .dsho-settings-heading,.dsho-settings-notifications>div{flex-wrap:wrap}
  .dsho-module-name{flex-basis:100%}
  .dsho-settings-grid{grid-template-columns:minmax(0,1fr)}
  .dsho-settings-section{padding:12px}
}
.dsho-headerButton{font:inherit;font-size:12.5px;font-weight:500;color:var(--dsw-alias-label-secondary);border:.5px solid var(--dsw-alias-border-l4);background:var(--dsw-alias-bg-layer-3);border-radius:7px;padding:3px 10px;cursor:pointer}
.dsho-headerButton:hover{border-color:var(--dsw-alias-label-dimmed);background:var(--dsw-alias-interactive-bg-hover)}
.dsho-board{box-sizing:border-box;height:100%;overflow:auto;padding:14px;color:var(--dsw-alias-label-primary,light-dark(#1f2329,#e8eaed));background:var(--dsw-alias-bg-layer-1,light-dark(#f7f8fa,#181818));--dsho-brand:light-dark(#1a73e8,#7ab8ff);--dsho-brand-ink:light-dark(#1557b0,#9cc4ff);--dsho-pos:light-dark(#188038,#4caf7d);--dsho-pos-ink:light-dark(#146c2f,#7ecfa2);--dsho-err:light-dark(#d93025,#ff6b61);--dsho-err-ink:light-dark(#b3261e,#ff8a80);--dsho-warn:light-dark(#a35200,#e8a04c);--dsho-line:var(--dsw-alias-border-l4,light-dark(#e4e7eb,rgb(255 255 255 / 10%)))}
.dsho-title{font-size:15px;font-weight:650;margin:0 0 12px}
.dsho-empty{color:var(--dsw-alias-label-tertiary);font-size:13px;line-height:1.6;border:.5px dashed var(--dsw-alias-border-l4);border-radius:12px;padding:18px;text-align:center}
.dsho-conv{position:relative;border:.5px solid var(--dsw-alias-border-l4);border-radius:12px;background:var(--dsw-alias-bg-layer-2,light-dark(#fff,#1f1f1f));margin:0 0 12px;overflow:hidden}
.dsho-conv-attention{border-color:color-mix(in srgb,var(--dsho-warn) 58%,transparent);animation:dsho-conv-ring 2.2s ease-out forwards}
@keyframes dsho-conv-ring{0%,68%{box-shadow:0 0 0 0 transparent}100%{box-shadow:0 0 0 3px color-mix(in srgb,var(--dsho-warn) 22%,transparent)}}
.dsho-convHead{display:flex;align-items:center;gap:8px;padding:12px 13px;border-bottom:.5px solid var(--dsw-alias-border-l2);cursor:pointer;user-select:none;outline:none}
.dsho-convHead:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dsho-convHead:focus-visible{box-shadow:inset 0 0 0 2px color-mix(in srgb,var(--dsho-brand) 45%,transparent)}
.dsho-conv-collapsed .dsho-convHead{border-bottom-color:transparent}
.dsho-chevron{flex:none;width:7px;height:7px;margin:0 2px 0 1px;border-right:1.5px solid var(--dsw-alias-label-tertiary);border-bottom:1.5px solid var(--dsw-alias-label-tertiary);transform:rotate(45deg) translateY(-1px);transition:transform .22s ease}
.dsho-conv-collapsed .dsho-chevron{transform:rotate(-45deg) translateY(-1px)}
.dsho-convTitle{min-width:0;flex:1;font-size:13px;font-weight:620;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
/* 高度折叠动画（grid 0fr/1fr） */
.dsho-body{display:grid;grid-template-rows:1fr;transition:grid-template-rows .24s ease}
.dsho-conv-collapsed .dsho-body{grid-template-rows:0fr}
.dsho-body>div{min-height:0;overflow:hidden}
/* 运行中：绿色描边 + 顶部扫光 */
.dsho-conv-active{border-color:color-mix(in srgb,var(--dsho-pos) 26%,transparent)}
/* 顶部柔光扫过：低亮度绿色光带，入场/出场整体淡入淡出，避免边缘突变 */
.dsho-conv-active::before{content:'';position:absolute;z-index:1;pointer-events:none;top:0;left:0;right:0;height:1.5px;background:linear-gradient(90deg,transparent 0%,color-mix(in srgb,var(--dsho-pos) 55%,transparent) 50%,transparent 100%);background-size:55% 100%;background-repeat:no-repeat;opacity:0;animation:dsho-sweep 2.6s ease-in-out infinite}
@keyframes dsho-sweep{0%{background-position:-45% 0;opacity:0}20%{opacity:.9}80%{opacity:.9}100%{background-position:145% 0;opacity:0}}
@media (prefers-reduced-motion:reduce){.dsho-conv-active::before,.dsho-chevron{animation:none;transition:none}.dsho-body{transition:none}.dsho-conv-attention{animation:none;box-shadow:0 0 0 3px color-mix(in srgb,var(--dsho-warn) 22%,transparent)}}
.dsho-badge{flex:none;display:inline-flex;align-items:center;gap:5px;border-radius:999px;padding:2px 9px;font-size:11px;font-weight:600;line-height:16px;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary);white-space:nowrap}
.dsho-badge-queued,.dsho-badge-provisioning{background:color-mix(in srgb,var(--dsho-brand) 13%,transparent);color:var(--dsho-brand-ink)}
.dsho-badge-running{background:color-mix(in srgb,var(--dsho-pos) 14%,transparent);color:var(--dsho-pos-ink);padding-left:7px}
.dsho-badge-running::before{content:'';width:6px;height:6px;border-radius:50%;background:currentColor;animation:dsho-pulse 1.5s ease-in-out infinite}
@media (prefers-reduced-motion:reduce){.dsho-badge-running::before{animation:none}}
.dsho-badge-completed{background:var(--dsho-pos);color:#fff}
.dsho-badge-idle{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}
.dsho-badge-input_required{background:color-mix(in srgb,var(--dsho-warn) 15%,transparent);color:var(--dsho-warn)}
.dsho-badge-failed{background:color-mix(in srgb,var(--dsho-err) 11%,transparent);color:var(--dsho-err-ink)}
.dsho-badge-interrupted{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-tertiary)}
.dsho-taskMuted{opacity:.75}
.dsho-meta{padding:6px 13px;color:var(--dsw-alias-label-tertiary,#9aa0a6);font-size:11px;line-height:1.6;border-bottom:.5px dashed var(--dsho-line)}
.dsho-open{font:inherit;flex:none;cursor:pointer;font-size:11px;line-height:16px;padding:3px 8px;border-radius:6px;border:1px solid var(--dsho-line);background:transparent;color:var(--dsho-brand)}
.dsho-open:hover{background:color-mix(in srgb,var(--dsho-brand) 8%,transparent)}
.dsho-open:active{background:color-mix(in srgb,var(--dsho-brand) 16%,transparent)}
.dsho-tasks{list-style:none;margin:0;padding:0}
.dsho-task{border-top:.5px dashed var(--dsw-alias-border-l2);padding:10px 13px;display:flex;flex-direction:column;gap:5px;border-radius:8px}
.dsho-task:first-child{border-top:none}
.dsho-taskHead{display:flex;align-items:center;gap:8px;font-size:12px}
.dsho-taskSubject{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--dsw-alias-label-primary)}
.dsho-note{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.5}
.dsho-subtle{margin:0;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:1.5}
.dsho-tag{flex:none;display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;border-radius:6px}
.dsho-tag svg{width:13px;height:13px;display:block}
.dsho-tag-silent{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-tertiary)}
.dsho-tag-scheduled{background:color-mix(in srgb,var(--dsho-brand) 13%,transparent);color:var(--dsho-brand-ink)}
.dsho-tag-card{background:color-mix(in srgb,#6941c6 13%,transparent);color:#6941c6}
.dsho-note{display:flex;gap:6px;align-items:baseline}
.dsho-noteTitle{flex:none;font-weight:600;font-size:11px;line-height:16px;padding:0 6px;border:.5px solid var(--dsho-line);border-radius:6px;background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-primary);white-space:nowrap}
.dsho-noteSep{flex:none;color:var(--dsw-alias-label-tertiary)}
.dsho-noteText{flex:1;min-width:0;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.dsho-note-live .dsho-noteText{background:linear-gradient(90deg,var(--dsw-alias-label-primary) 30%,var(--dsho-brand) 50%,var(--dsw-alias-label-primary) 70%);background-size:200% 100%;-webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent;animation:dsho-shimmer 1.8s linear infinite}
@keyframes dsho-shimmer{0%{background-position:120% 0}100%{background-position:-80% 0}}
@media (prefers-reduced-motion:reduce){.dsho-note-live .dsho-noteText{animation:none;background:none;-webkit-text-fill-color:currentcolor}}
.dsho-expander{flex:none;border:none;background:none;color:var(--dsho-brand);font-size:11px;cursor:pointer;padding:0}
.dsho-detail{margin-top:2px;padding:8px 10px;background:var(--dsw-alias-bg-layer-3);border-radius:8px;font-size:12px;color:var(--dsw-alias-label-secondary);line-height:1.6;max-height:220px;overflow:auto;display:flex;flex-direction:column;gap:6px}
.dsho-detailSec b{color:var(--dsw-alias-label-primary);font-weight:600}
.dsho-arts{display:flex;flex-wrap:wrap;gap:6px;margin-top:4px}
.dsho-art{display:inline-flex;align-items:center;gap:5px;border:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1,#fff);border-radius:6px;padding:3px 8px;font-size:11px;color:var(--dsho-brand);cursor:pointer}
.dsho-art:hover{background:color-mix(in srgb,var(--dsho-brand) 8%,transparent)}
.dsho-art svg{width:12px;height:12px}
.dsho-taskFoot{display:flex;align-items:center;flex-wrap:wrap;gap:6px 10px;margin-top:7px;padding:4px 7px;border-radius:6px;background:light-dark(#f6f6f8,#242426);font-size:11px;color:var(--dsw-alias-label-tertiary)}
.dsho-modelCredit{display:inline-flex;align-items:center;justify-content:flex-end;gap:4px;min-width:0;margin-left:auto;color:var(--dsw-alias-label-tertiary);font-size:10px;line-height:17px;white-space:nowrap}
.dsho-modelSpark{color:color-mix(in srgb,var(--dsho-brand) 68%,var(--dsw-alias-label-tertiary));font-size:11px}
.dsho-modelName{max-width:260px;overflow:hidden;text-overflow:ellipsis;color:var(--dsw-alias-label-secondary);font-family:"SFMono-Regular",Consolas,monospace;font-size:10px}
/* 折叠态：仅显示问题卡、待办框与最新任务时间细行（任务区/工作区随 body 折叠） */
.dsho-collapsedTime{display:none;padding:6px 13px;font-size:10.5px;color:var(--dsw-alias-label-tertiary);border-top:.5px dashed var(--dsho-line);background:light-dark(#f6f6f8,#242426)}
.dsho-conv-collapsed .dsho-collapsedTime{display:flex;align-items:center;flex-wrap:wrap;gap:8px}
/* 任务框：圈住多轮任务，默认只显示最新一轮 */
.dsho-taskBox{margin:10px 13px;border:1px solid var(--dsho-line);border-radius:10px;overflow:hidden}
.dsho-taskBoxHead{display:flex;align-items:center;gap:6px;padding:7px 11px;font-size:11.5px;font-weight:600;color:var(--dsw-alias-label-secondary);cursor:pointer;background:var(--dsw-alias-bg-layer-3);user-select:none}
.dsho-taskBoxHead .dsho-chevron{transform:rotate(45deg) translateY(-1px)}
.dsho-taskBox-collapsed .dsho-taskBoxHead .dsho-chevron{transform:rotate(-45deg) translateY(0)}
.dsho-taskBoxCnt{margin-left:auto;font-weight:400;color:var(--dsw-alias-label-tertiary);font-size:10.5px}
.dsho-taskBox .dsho-tasks{margin:0 0 4px}
.dsho-taskBox-collapsed .dsho-task:not(:first-child){display:none}
.dsho-taskBox .dsho-task{padding:9px 11px}
/* 问题卡：warn 色系，看板侧作答入口 */
.dsho-ask{box-sizing:border-box;max-width:100%;overflow:hidden;margin:10px 13px 0;border:1px solid color-mix(in srgb,var(--dsho-warn) 35%,transparent);border-radius:10px;background:color-mix(in srgb,var(--dsho-warn) 5%,transparent);padding:10px 12px}
.dsho-askEntry{animation:dsho-ask-flash 1.1s ease-in-out 2}
@keyframes dsho-ask-flash{0%,100%{box-shadow:none}50%{border-color:var(--dsho-warn);box-shadow:0 0 0 3px color-mix(in srgb,var(--dsho-warn) 18%,transparent)}}
.dsho-askIcon{flex:none;width:14px;height:14px;border-radius:50%;background:var(--dsho-warn);color:#fff;display:inline-flex;align-items:center;justify-content:center;font-size:9px}
.dsho-askEntry{display:flex;align-items:center;gap:9px;width:calc(100% - 26px);text-align:left;font:inherit;cursor:pointer;color:var(--dsw-alias-label-primary)}
.dsho-askEntry:hover{border-color:var(--dsho-warn);background:color-mix(in srgb,var(--dsho-warn) 10%,var(--dsw-alias-bg-layer-2,light-dark(#fff,#202124)))}
.dsho-askEntry>span:nth-child(2){flex:1;min-width:0;display:grid;gap:2px}
.dsho-askEntry b{font-size:12px;font-weight:650;line-height:1.4}
.dsho-askEntry small{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary);font-size:11px}
.dsho-askEntry>span:last-child{color:var(--dsho-warn);font-size:11px;font-weight:650;white-space:nowrap}
.dsho-detail-err{background:color-mix(in srgb,var(--dsho-err) 5%,transparent)}
.dsho-dur{font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary)}
.dsho-dur-live{color:var(--dsho-pos-ink);font-weight:600}
.dsho-toast{position:sticky;bottom:12px;left:0;right:0;margin:8px auto 0;width:fit-content;max-width:90%;background:#1f2329;color:#fff;font-size:12px;padding:6px 14px;border-radius:999px;box-shadow:0 4px 14px rgb(0 0 0 / 18%);z-index:5;animation:dsho-toast-in .18s ease}
@keyframes dsho-toast-in{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
.dsho-error{color:var(--dsw-alias-label-error,#d93025)}

.dsho-steps{list-style:none;margin:6px 0 0;padding:6px 10px;border:.5px solid var(--dsw-alias-border-l4);border-radius:8px;background:var(--dsw-alias-bg-layer-3);display:inline-block;min-width:220px;max-width:100%}
.dsho-steps li{display:flex;align-items:center;gap:7px;font-size:12px;line-height:1.6;color:var(--dsw-alias-label-tertiary)}
.dsho-steps li.dsho-step-in_progress{color:var(--dsw-alias-label-primary);font-weight:500}
.dsho-steps li.dsho-step-completed{color:var(--dsw-alias-label-tertiary)}
.dsho-stepIcon{flex:none;width:14px;height:14px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:10px;border:1.5px solid var(--dsw-alias-border-l4)}
.dsho-step-completed .dsho-stepIcon{background:color-mix(in srgb,var(--dsho-pos) 15%,transparent);color:var(--dsho-pos-ink);border-color:transparent}
.dsho-step-in_progress .dsho-stepIcon{background:color-mix(in srgb,var(--dsho-brand) 15%,transparent);color:var(--dsho-brand-ink);border-color:transparent;animation:dsho-pulse 1.5s ease-in-out infinite}
/* 用户待办框：折叠/展开都显示，位于工作区行上方 */
.dsho-todos{margin:10px 13px 0;border:.5px solid var(--dsw-alias-border-l4);border-radius:10px;background:var(--dsw-alias-bg-layer-3);padding:6px 10px 8px}
.dsho-conv-collapsed .dsho-todos{margin-top:0;margin-bottom:10px}
.dsho-todosHead{display:flex;align-items:center;gap:6px;font-size:11px;font-weight:600;color:var(--dsw-alias-label-secondary);padding:2px 0 5px}
.dsho-todosCount{font-weight:500;color:var(--dsw-alias-label-tertiary)}
.dsho-todo{display:flex;flex-wrap:wrap;align-items:flex-start;gap:8px;padding:5px 0;border-top:.5px dashed var(--dsw-alias-border-l2)}
.dsho-todo:first-of-type{border-top:none}
.dsho-todoCheck{flex:none;width:15px;height:15px;margin-top:1px;border-radius:50%;border:1.5px solid var(--dsw-alias-border-l4);background:var(--dsw-alias-bg-layer-2,#fff);display:inline-flex;align-items:center;justify-content:center;font-size:10px;color:transparent;cursor:pointer;padding:0;transition:border-color .15s}
.dsho-todoCheck:hover{border-color:var(--dsho-pos)}
.dsho-todo-done .dsho-todoCheck{background:color-mix(in srgb,var(--dsho-pos) 15%,transparent);border-color:transparent;color:var(--dsho-pos-ink)}
.dsho-todoBody{flex:1;min-width:0;cursor:pointer}
.dsho-todoLine{display:flex;align-items:baseline;gap:8px;min-width:0}
.dsho-todoTitle{min-width:0;font-size:12px;font-weight:550;color:var(--dsw-alias-label-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dsho-todo-done .dsho-todoTitle{color:var(--dsw-alias-label-tertiary);text-decoration:line-through;font-weight:400}
.dsho-todoTime{flex:none;display:inline-flex;align-items:center;font-size:10px;color:var(--dsw-alias-label-tertiary);border:.5px solid var(--dsho-line);border-radius:999px;padding:0 7px;line-height:15px;background:var(--dsw-alias-bg-layer-2,#fff);white-space:nowrap}
.dsho-todoTime-soon{color:var(--dsho-warn);border-color:color-mix(in srgb,var(--dsho-warn) 35%,transparent);background:color-mix(in srgb,var(--dsho-warn) 6%,transparent)}
.dsho-todoTime-over{color:var(--dsho-err);border-color:color-mix(in srgb,var(--dsho-err) 35%,transparent);background:color-mix(in srgb,var(--dsho-err) 6%,transparent)}
.dsho-todoTime-active{color:var(--dsho-brand-ink,var(--dsho-brand));border-color:color-mix(in srgb,var(--dsho-brand) 35%,transparent);background:color-mix(in srgb,var(--dsho-brand) 6%,transparent)}
@keyframes dsho-pulse{0%,100%{opacity:.35}50%{opacity:1}}
.dsho-todoPriority{flex:none;font-size:10px;font-weight:600;border-radius:999px;padding:0 7px;line-height:15px;border:.5px solid transparent}
.dsho-todoPriority-P0{color:#d5483f;border-color:color-mix(in srgb,#d5483f 35%,transparent);background:color-mix(in srgb,#d5483f 8%,transparent)}
.dsho-todoPriority-P1{color:#d97706;border-color:color-mix(in srgb,#d97706 35%,transparent);background:color-mix(in srgb,#d97706 8%,transparent)}
.dsho-todoPriority-P2{color:#a87900;border-color:color-mix(in srgb,#a87900 35%,transparent);background:color-mix(in srgb,#a87900 8%,transparent)}
.dsho-todoPriority-P3{color:#2f8f57;border-color:color-mix(in srgb,#2f8f57 35%,transparent);background:color-mix(in srgb,#2f8f57 8%,transparent)}
.dsho-todo-done .dsho-todoTime{opacity:.55;text-decoration:line-through}
.dsho-todoDetail{display:none;padding:4px 0 2px}
.dsho-todo-open .dsho-todoDetail{display:block}
.dsho-dRow{display:flex;gap:6px;align-items:flex-start;margin-top:4px;font-size:11px;color:var(--dsw-alias-label-secondary);line-height:1.6}
.dsho-dRow:first-child{margin-top:0}
.dsho-dIcon{flex:none;width:16px;text-align:center;font-size:11px;margin-top:1px;filter:grayscale(.35);opacity:.85}
.dsho-dText{flex:1;min-width:0;white-space:pre-wrap}
.dsho-dChips{flex:1;min-width:0;display:flex;flex-wrap:wrap;gap:4px}
.dsho-chip{display:inline-flex;align-items:center;gap:4px;font-size:10px;border-radius:6px;padding:2px 7px;border:.5px solid transparent;cursor:pointer;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsho-chip-link{color:var(--dsho-brand-ink,var(--dsho-brand));background:color-mix(in srgb,var(--dsho-brand) 7%,transparent);border-color:color-mix(in srgb,var(--dsho-brand) 25%,transparent)}
.dsho-chip-file{color:#6941c6;background:color-mix(in srgb,#7a5af5 7%,transparent);border-color:color-mix(in srgb,#7a5af5 25%,transparent)}
.dsho-chip-person{color:#0e7c86;background:color-mix(in srgb,#0e7c86 7%,transparent);border-color:color-mix(in srgb,#0e7c86 25%,transparent)}
.dsho-chip-person b{font-weight:550}
.dsho-chip-person em{font-style:normal;opacity:.75}
.dsho-chip-place{color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2,#fff);border-color:var(--dsw-alias-border-l4);cursor:default}
.dsho-todo-cancelled .dsho-todoCheck{background:transparent;border-color:transparent;color:var(--dsw-alias-label-tertiary);cursor:default;opacity:.7}
.dsho-todo-cancelled .dsho-todoTitle{color:var(--dsw-alias-label-tertiary);text-decoration:line-through;font-weight:400}
.dsho-todo-cancelled .dsho-todoTime{opacity:.55;text-decoration:line-through}
.dsho-todoCancelledTag{margin-left:6px;font-size:10px;font-weight:400;color:var(--dsw-alias-label-tertiary);border:.5px solid var(--dsho-line);border-radius:999px;padding:0 6px;line-height:14px;text-decoration:none;display:inline-block}

/* ═══ 会话/日程双页签（独立于标题的维度切换行） ═══ */
.dsho-tabs{display:flex;gap:6px;margin:0 0 10px}
.dsho-tab{position:relative;font:inherit;font-size:12px;font-weight:500;letter-spacing:.2px;border:.5px solid var(--dsw-alias-border-l4);background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-secondary);border-radius:8px;padding:3px 14px;cursor:pointer}
.dsho-tab.on{background:color-mix(in srgb,var(--dsho-brand) 12%,transparent);border-color:color-mix(in srgb,var(--dsho-brand) 35%,transparent);color:var(--dsho-brand-ink,var(--dsho-brand))}
.dsho-tab .dsho-notif{position:absolute;top:-4px;right:-4px;width:10px;height:10px;border-radius:50%;border:2px solid var(--dsw-alias-bg-layer-1)}
.dsho-notif-running,.dsho-notif-completed{background:var(--dsho-pos)}
.dsho-notif-failed{background:var(--dsho-err)}
.dsho-notif-input_required{background:var(--dsho-warn)}

/* ═══ 日程页：月历 + 日列表 ═══ */
.dsho-cal{margin:0 0 12px;padding:12px 10px 10px;border:.5px solid var(--dsw-alias-border-l4);border-radius:14px;background:var(--dsw-alias-bg-layer-2);box-shadow:0 5px 20px rgb(31 35 41 / 3%)}
.dsho-calHead{display:flex;align-items:center;justify-content:space-between;margin:0 1px 10px;gap:8px}
.dsho-calHeading{display:flex;align-items:baseline;gap:7px;min-width:0}
.dsho-calTitle{font-size:14px;font-weight:680;color:var(--dsw-alias-label-primary);white-space:nowrap}
.dsho-calSubtitle{font-size:9px;color:var(--dsw-alias-label-tertiary);white-space:nowrap}
.dsho-calNav{display:flex;gap:4px}
.dsho-calNav button{font:inherit;width:26px;height:26px;border-radius:7px;border:.5px solid var(--dsw-alias-border-l4);background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-secondary);cursor:pointer;font-size:13px;line-height:1}
.dsho-calNav button.wide{width:auto;padding:0 9px;font-size:10px}
.dsho-calNav button:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dsho-calMonth{overflow:hidden;border:.5px solid var(--dsw-alias-border-l4);border-radius:11px;background:var(--dsw-alias-bg-layer-2);--fc-breezy-background:transparent;--fc-breezy-foreground:var(--dsw-alias-label-primary);--fc-breezy-border:var(--dsw-alias-border-l4);--fc-breezy-strong-border:var(--dsw-alias-border-l4);--fc-breezy-muted-foreground:var(--dsw-alias-label-tertiary);--fc-breezy-faint-foreground:var(--dsw-alias-label-tertiary)}
.dsho-calMonth a{color:inherit;text-decoration:none}
.dsho-calView{font-family:inherit;font-size:10px}
.dsho-dowCell{padding:6px 0!important;text-align:center!important}
.dsho-dow{display:block;text-align:center;font-size:9px;font-weight:550;color:var(--dsw-alias-label-tertiary)}
.dsho-dow.weekend{color:color-mix(in srgb,var(--dsho-warn) 65%,var(--dsw-alias-label-tertiary))}
.dsho-calWeek{min-height:100px}
.dsho-day{cursor:pointer;transition:background-color .15s ease}
.dsho-calMonth .dsho-day.today{background:transparent}
.dsho-day:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dsho-day.sel{background:color-mix(in srgb,var(--dsho-brand) 6%,transparent)}
.dsho-calMonth .dsho-day.today.sel{background:color-mix(in srgb,var(--dsho-brand) 6%,transparent)}
.dsho-dayInner{min-width:0}
.dsho-dayTop{display:flex;justify-content:flex-start;padding:4px 3px 1px!important}
.dsho-day.today .dsho-dayTop>[aria-hidden="true"]{background:transparent!important;color:inherit!important;box-shadow:none!important}
.dsho-dayNum{display:inline-flex;align-items:center;justify-content:center;min-width:20px;height:20px;padding:0 3px;border-radius:6px;font-size:10px;font-weight:520;line-height:20px;color:var(--dsw-alias-label-primary)}
.dsho-day.dim .dsho-dayNum{color:color-mix(in srgb,var(--dsw-alias-label-tertiary) 55%,transparent)}
.dsho-day.today .dsho-dayNum{background:var(--dsho-brand);color:#fff;font-weight:650;box-shadow:0 2px 6px color-mix(in srgb,var(--dsho-brand) 25%,transparent)}
.dsho-day.today.sel .dsho-dayNum{box-shadow:0 0 0 2px color-mix(in srgb,var(--dsho-brand) 16%,transparent)}
.dsho-calEvent{min-width:0;min-height:12px;margin:1px 0;border:0!important;border-radius:0;background:var(--fc-event-color,var(--dsho-brand))!important;color:#fff!important;box-shadow:none;cursor:pointer}
.dsho-calEvent:hover{filter:brightness(.96);box-shadow:inset 0 0 0 1px rgb(255 255 255 / 22%)}
.dsho-calEvent.start{margin-left:2px;border-radius:5px 0 0 5px}
.dsho-calEvent.end{margin-right:2px;border-radius:0 5px 5px 0}
.dsho-calEvent.start.end{border-radius:5px}
.dsho-calEvent.done{opacity:.48}
.dsho-calEventInner{display:block;min-width:0;padding:0 4px!important;overflow:hidden;color:inherit;font-size:8px;font-weight:580;line-height:12px;text-overflow:ellipsis;white-space:nowrap}
.dsho-calEvent.done .dsho-calEventInner{text-decoration:line-through}
.dsho-calMore{align-self:center;justify-self:start;height:10px;margin:0 0 0 4px;padding:0;border:0;background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:8px;line-height:10px;cursor:pointer}
.dsho-calMore:hover{color:var(--dsho-brand-ink)}
.dsho-calLegend{display:flex;align-items:center;gap:9px;margin:9px 2px 0;color:var(--dsw-alias-label-tertiary);font-size:8px}
.dsho-calLegend span{display:inline-flex;align-items:center;gap:3px}
.dsho-calLegend i{display:inline-block;width:11px;height:5px;border-radius:3px}
.dsho-calLegend-P0{background:#d5483f}.dsho-calLegend-P1{background:#d97706}.dsho-calLegend-P2{background:#a87900}.dsho-calLegend-P3{background:#2f8f57}
.dsho-calLegend .dsho-calLegendHint{margin-left:auto}
.dsho-dayPanel,.dsho-unscheduled{margin:0 0 12px;padding:11px 12px 7px;border:.5px solid var(--dsw-alias-border-l4);border-radius:13px;background:var(--dsw-alias-bg-layer-2)}
.dsho-dayTitle{display:flex;align-items:baseline;gap:7px;margin:0 0 5px;font-size:12px;font-weight:650}
.dsho-dayTitle .cnt{color:var(--dsw-alias-label-tertiary);font-weight:400;font-size:10px}
.dsho-dayTitle .dsho-todayTag{padding:1px 6px;border-radius:999px;background:color-mix(in srgb,var(--dsho-brand) 9%,transparent);color:var(--dsho-brand-ink);font-size:9px;font-weight:600}
.dsho-dayEmpty{margin:8px 0 11px;color:var(--dsw-alias-label-tertiary);font-size:11px;text-align:center}
.dsho-unscheduled{padding-bottom:7px}
.dsho-unscheduledHead{display:flex;align-items:center;flex-wrap:wrap;gap:7px;margin-bottom:4px}
.dsho-unscheduledTitle{font-size:12px;font-weight:650}
.dsho-unscheduledCount{display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:18px;padding:0 5px;border-radius:999px;background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-secondary);font-size:9px}
.dsho-unscheduledRule{margin-left:auto;color:var(--dsw-alias-label-tertiary);font-size:9px}
.dsho-groupLabel{font-size:10.5px;color:var(--dsw-alias-label-tertiary);margin:10px 2px 2px}
.dsho-groupLabel.overdue{color:var(--dsho-err-ink,var(--dsho-err));font-weight:600}

/* 日程行来源回链（日程页多的一行） */
.dsho-src{flex-basis:100%;font-size:10px;color:var(--dsw-alias-label-tertiary);margin:2px 0 0 23px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
`
export function adoptStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return
  const tag = document.createElement('style')
  tag.id = STYLE_ID
  tag.textContent = `${fullCalendarStyles}\n${CSS}`
  document.head.appendChild(tag)
}
