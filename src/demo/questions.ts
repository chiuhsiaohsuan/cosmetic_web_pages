import { DEMO_POLICY as P, DEMO_FIXTURES as F } from './fixtures';
export interface Question {id:string;label:string;kind:'radio'|'multi'|'number'|'text'|'date';options?:string[];suggestion?:string;min?:number;max?:number;when?:{id:string;values:string[]};}
export interface QuestionGroup {id:string;title:string;intro:string;questions:Question[];}
const extra=['未決','其他'];const options=(...x:string[])=>[...x,...extra];
export const POLICY_QUESTIONS:QuestionGroup[]=[
 {id:'M1',title:'消費回饋與等待期',intro:'何時給點、給多少、多久能用？展示值僅是討論參考。',questions:[
 {id:'earnEvent',label:'什麼時候發待生效點數？',kind:'radio',options:options('訂單完成','付款確認'),suggestion:'訂單完成'},
 {id:'perAmount',label:'每消費多少元計算回饋（NT$）',kind:'number',min:1,suggestion:String(P.perAmount)},
 {id:'earnPoints',label:'回饋幾點',kind:'number',min:1,suggestion:String(P.earnPoints)},
 {id:'minimum',label:'最低商品消費門檻（NT$；0 代表無門檻）',kind:'number',min:0,suggestion:String(P.minAmount)},
 {id:'waitDays',label:'幾天後可使用',kind:'number',min:0,max:3650,suggestion:String(P.maturityDays)}]},
 {id:'M2',title:'效期與提醒',intro:'晚處理時點數會不會延後到期？提醒方式也是公司的服務承諾。',questions:[
 {id:'expiryBasis',label:'效期從何時起算？',kind:'radio',options:options('原定生效日（晚處理不延長）','實際處理生效日'),suggestion:'原定生效日'},
 {id:'months',label:'生效後幾個日曆月到期',kind:'number',min:1,max:120,suggestion:String(P.expiryMonths)},
 {id:'notices',label:'希望提供哪些提醒？（可複選）',kind:'multi',options:options('站內到期前 30 天','站內到期前 7 天','到期當日通知','Email','LINE'),suggestion:'站內 30 / 7 天'},
 {id:'latePolicy',label:'延遲生效、漏提醒時如何向會員說明或補救？',kind:'text'}]},
 {id:'M3',title:'商品、限制與運費',intro:'點數只換指定商品，不與現金混合折抵。收運費還需要確定付款與退款流程。',questions:[
 {id:'catalog',label:'哪些商品可以兌換？',kind:'text',suggestion:'指定展示禮盒（實際商品待核）'},
 {id:'pointsCost',label:'代表商品需要幾點（其他商品請在備註列清單）',kind:'number',min:1,suggestion:String(F.products[0].points)},
 {id:'perOrder',label:'每單最多幾件',kind:'number',min:1,max:99,suggestion:String(P.perOrderLimit)},
 {id:'memberLimit',label:'是否另設每人累計或每日上限？',kind:'radio',options:options('只限制每單','另設每人限制')},
 {id:'memberLimitDetail',label:'每人限制的數值、週期與時區',kind:'text',when:{id:'memberLimit',values:['另設每人限制']}},
 {id:'starts',label:'預計開始日期（台灣時間）',kind:'date'},{id:'ends',label:'預計結束日期（台灣時間）',kind:'date'},
 {id:'shipping',label:'兌換商品的配送方式？',kind:'radio',options:options('免運','固定運費','點數達門檻免運','特殊配送暫不開放'),suggestion:'免運'},
 {id:'fee',label:'運費金額（NT$）',kind:'number',min:0,when:{id:'shipping',values:['固定運費','點數達門檻免運']}},
 {id:'threshold',label:'幾點以上免運',kind:'number',min:1,when:{id:'shipping',values:['點數達門檻免運']}},
 {id:'payments',label:'運費付款方式（可複選；不是商品混合折抵）',kind:'multi',options:options('銀行匯款','線上付款','貨到付款'),when:{id:'shipping',values:['固定運費','點數達門檻免運']}}]},
 {id:'M4',title:'取消、退貨與返點',intro:'目前沒有正式返點功能。暫不提供自助按鈕，也必須有人受理及履行會員權益。',questions:[
 {id:'returns',label:'希望如何受理取消或退貨？',kind:'radio',options:options('僅未出貨取消','退貨驗收後按數量處理','先由客服受理並交公司裁決')},
 {id:'returnExpiry',label:'若返點，效期如何處理？',kind:'radio',options:options('原批次原效期','新效期','個案裁決')},
 {id:'returnHandling',label:'過期點數、部分退貨、運費退款與回庫存如何處理？',kind:'text'}]},
 {id:'M5',title:'回饋追回與負債',intro:'現金訂單退款後，已經使用的回饋點數要怎麼處理？目前只有負債阻擋，沒有自動追回流程。',questions:[
 {id:'recovery',label:'需要追回回饋時如何處理？',kind:'radio',options:options('只追回未使用，超出部分由公司審核承擔','已使用部分形成點數負債')},
 {id:'settlement',label:'負債如何清理？',kind:'radio',options:options('未來入點先抵債','具名人工裁決'),when:{id:'recovery',values:['已使用部分形成點數負債']}},
 {id:'heldHandling',label:'退款或來源取消而被保留的批次，誰負責追蹤？',kind:'text'}]},
 {id:'M6',title:'人工調整與核准權限',intro:'誰能提出、誰核准、誰執行？管理員身分不等於可任意改餘額。',questions:[
 {id:'adjustments',label:'是否提供人工調點？',kind:'radio',options:options('首期不提供，保留查核與案件受理','申請與另一人核准','另定緊急例外及追認')},
 {id:'adjustLimit',label:'單次人工調整上限（點）',kind:'number',min:1,when:{id:'adjustments',values:['申請與另一人核准','另定緊急例外及追認']}},
 {id:'roles',label:'請列受理、核准、執行及獨立覆核負責人或職務',kind:'text'}]},
 {id:'M7',title:'停權、刪除與資料保留',intro:'帳號不能登入不代表點數已清算；點數與訂單追溯仍要保留。',questions:[
 {id:'suspension',label:'停權期間效期如何計算？',kind:'radio',options:options('效期持續，復權不延展','凍結或延展效期')},
 {id:'deletion',label:'刪除帳號與未結點數如何處理？',kind:'radio',options:options('保留去識別錨點與交易鏈，另受理權益','另定封存及清算流程')},
 {id:'retentionDays',label:'資料預計保留天數（未決可留白，需指定負責人確認）',kind:'number',min:1},
 {id:'privacyOwner',label:'個資與會員權益處理負責人 / 程序',kind:'text'}]}
];
export type AnswerValue=string|string[]|number|null;
export function visible(q:Question,a:Record<string,AnswerValue>){return !q.when||q.when.values.includes(String(a[q.when.id]??''));}
export function valueProblem(q:Question,v:AnswerValue|undefined){if(v===undefined||v===null||v===''||Array.isArray(v)&&!v.length)return '尚未填寫';if(Array.isArray(v)&&v.includes('未決')||v==='未決')return '選為未決，需要補充資訊';if(q.kind==='number'&&(!Number.isSafeInteger(Number(v))||Number(v)<(q.min??0)||Number(v)>(q.max??2147483647)))return '請填範圍內的整數';return '';}
export function exportAnswers(a:Record<string,AnswerValue>,notes:Record<string,string>,owner:string,date:string,memo:string){const groups=POLICY_QUESTIONS.map(g=>({id:g.id,title:g.title,notes:notes[g.id]??'',answers:g.questions.map(q=>{const active=visible(q,a),value=a[q.id]??null;let missing=active?valueProblem(q,value):'';if(active&&(value==='其他'||Array.isArray(value)&&value.includes('其他'))&&!notes[g.id]?.trim())missing='選擇其他，請補充本組備註';return{id:q.id,question:q.label,active,value,missing,suggestionOnly:q.suggestion??null};})}));const missing=groups.flatMap(g=>g.answers.filter(q=>q.missing).map(q=>g.id+' '+q.question+'：'+q.missing));if(!owner.trim())missing.push('政策負責人尚未填寫');if(!date)missing.push('核准日期尚未填寫（日期本身不表示已核准）');const starts=String(a['starts']??''),ends=String(a['ends']??'');if(starts&&ends&&ends<starts)missing.push('結束日期早於開始日期');return{formatVersion:1,kind:'executive_discussion_draft',companyApproved:false,owner,approvalDate:date,memo,complete:missing.length===0,missing,groups};}
export function markdownAnswers(r:ReturnType<typeof exportAnswers>){return '# 承檍生技點數政策討論摘要\n\n主管功能展示 / 模擬資料 / 非真實交易\n\n狀態：討論草稿，非正式核准\n政策負責人：'+(r.owner||'未填')+'\n核准日期（僅記錄）：'+(r.approvalDate||'未填')+'\n備註：'+r.memo+'\n\n'+r.groups.map(g=>'## '+g.id+' '+g.title+'\n\n'+g.answers.map(a=>'- '+a.question+'：'+(!a.active?'不適用（保留先前回答：'+(a.value===null||a.value===''?'未填':Array.isArray(a.value)?a.value.join('、'):String(a.value))+'）':a.value===null||a.value===''?'未填':Array.isArray(a.value)?a.value.join('、'):String(a.value))+(a.missing?'〔'+a.missing+'〕':'')).join('\n')+'\n\n本組備註：'+g.notes).join('\n\n')+'\n\n## 待補資訊\n\n'+(r.missing.map(m=>'- '+m).join('\n')||'已填寫，仍需公司正式核准。')+'\n';}

