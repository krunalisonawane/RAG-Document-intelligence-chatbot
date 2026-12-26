export const dateAgo = (days: number) => new Date(Date.now() - days * 86400000).toISOString();
export const dateLabel = (date: string, options: Intl.DateTimeFormatOptions = {month:'short',day:'numeric',year:'numeric'}) => new Date(date).toLocaleDateString('en-US', options);
export const categories = ['HR Policies', 'Finance', 'Legal', 'IT & Security', 'Operations', 'General'];
export type DocStatus = 'Indexed' | 'Processing' | 'Failed';
export type Doc = {id: string; name: string; category: string; date: string; size: string; status: DocStatus; pages: number; chunks: number; description: string};
export const initialDocs: Doc[] = [
  { id:'handbook', name:'Employee_Handbook_2026.pdf', category:'HR Policies', date:dateAgo(0), size:'4.8 MB', status:'Indexed', pages:48, chunks:126, description:'Employee benefits, workplace standards, and internal policies.' },
  { id:'leave', name:'HR_Leave_Policy.pdf', category:'HR Policies', date:dateAgo(1), size:'1.2 MB', status:'Indexed', pages:8, chunks:24, description:'Annual leave, eligibility, and the approval process.' },
  { id:'finance', name:'Financial_Annual_Report.pdf', category:'Finance', date:dateAgo(2), size:'8.6 MB', status:'Processing', pages:92, chunks:0, description:'Year-end performance and consolidated financial statements.' },
  { id:'security', name:'IT_Security_Guidelines.pdf', category:'IT & Security', date:dateAgo(3), size:'2.4 MB', status:'Indexed', pages:22, chunks:57, description:'Baseline information security controls and reporting requirements.' },
  { id:'remote', name:'Remote_Work_Policy.pdf', category:'Operations', date:dateAgo(4), size:'960 KB', status:'Failed', pages:6, chunks:0, description:'Flexible work expectations, schedules, and approvals.' },
  ...Array.from({length:243}, (_,i):Doc => {
    const names = ['Benefits_Reference','Budget_Review','Compliance_Manual','Access_Control_Standard','Operating_Procedures','Workspace_Guide'];
    const status = i<228?'Indexed':i<238?'Processing':'Failed';
    return {id:`record-${i}`, name:`${names[i%6]}_${String(Math.floor(i/6)+1).padStart(2,'0')}.pdf`, category:categories[i%6], date:dateAgo(5+(i<7?i:29+Math.floor(i/4))), size:`${(1+(i%43)/10).toFixed(1)} MB`, status, pages:8+i%34, chunks:status==='Indexed'?24+i%68:0, description:`Reference material for ${categories[i%6].toLowerCase()}.`};
  }),
];
export const sources = [
  {id:'leave', name:'Employee_Leave_Policy.pdf', page:4, pages:8, ref:'CHUNK_004', section:'Annual leave entitlement', text:'Eligible employees are entitled to 20 days of annual leave per calendar year.', context:'Annual leave is subject to company approval and eligibility requirements. Requests should be submitted through the HR portal.'},
  {id:'handbook', name:'Employee_Handbook_2026.pdf', page:12, pages:48, ref:'CHUNK_028', section:'Time off and benefits', text:'Full-time employees receive 20 days of paid annual leave, prorated for partial years of employment.', context:'The handbook also covers workplace conduct, onboarding, and employee benefits.'},
  {id:'remote', name:'Remote_Work_Policy.pdf', page:3, pages:6, ref:'CHUNK_007', section:'Hybrid work arrangements', text:'Eligible employees may work remotely up to two days per week with manager approval.', context:'Employees are expected to maintain regular working hours and be reachable during core business hours. This is a retained demo excerpt.'},
  {id:'security', name:'IT_Security_Guidelines.pdf', page:7, pages:22, ref:'CHUNK_019', section:'Account security', text:'Multi-factor authentication is required for all company accounts.', context:'Report security incidents promptly to IT and use only approved devices and software.'},
];
export type Verdict = 'Verified' | 'Needs Review' | 'Rejected';
export type Answer = {text:string; verdict:Verdict; score:number; citations:string[]; reason?:string};
export type Message = {id:string; question:string; answer:Answer};
export type Chat = {id:string; title:string; date:string; user:string; messages:Message[]};
export type Event = {id:string; question:string; user:string; date:string; answer:Answer; latency:number; retrieval:number; department:string};
export const prompts = [
  "What is the company's annual leave policy?",
  'Summarize the employee handbook.',
  'What are the remote working guidelines?',
  'Explain the IT security policy.',
];
export function demoAnswer(query:string):Answer {
  const q=query.toLowerCase();
  const verified = (text:string, citations:string[], score:number):Answer => ({text,citations,score,verdict:'Verified'});
  if (/phone number|roadmap|personal|unreleased/.test(q)) return {text:"I couldn't find sufficient information in the uploaded documents to answer this question.", verdict:'Rejected', score:0, citations:[], reason:'Insufficient supporting evidence'};
  if (/leave|vacation|time off/.test(q)) return verified('According to the Employee Leave Policy, eligible employees are entitled to 20 days of annual leave per year, subject to company approval and eligibility requirements.', ['leave','handbook'],98);
  if (/handbook|benefits/.test(q)) return verified('The employee handbook covers workplace conduct, onboarding, and employee benefits. Full-time employees receive 20 days of paid annual leave, prorated for partial years of employment.', ['handbook'],97);
  if (/remote|hybrid|home/.test(q)) return verified('Eligible employees can work remotely up to two days each week with manager approval. They should remain reachable during core business hours.', ['remote'],96);
  if (/security|authentication|password/.test(q)) return verified('All company accounts require multi-factor authentication. Use approved devices and software and promptly report security incidents to IT.', ['security'],99);
  if (/financial|revenue|annual report/.test(q)) return {text:'The annual report is still being indexed in this demo. The available reference does not support a financial summary.',verdict:'Needs Review',score:54,citations:[],reason:'Financial report indexing is incomplete'};
  return {text:"I couldn't find sufficient information in the uploaded documents to answer this question.", verdict:'Rejected',score:0,citations:[],reason:'Insufficient supporting evidence'};
}
const chatTitles = ['Employee Leave Policy','Work From Home Rules','Annual Financial Summary','IT Security Guidelines'];
const chatQuestions = [prompts[0],prompts[2],'Summarize the annual financial report.',prompts[3]];
const users=['Alex Morgan','Sarah Chen','James Wilson','Priya Patel'];
export const initialChats:Chat[]=chatTitles.map((title,i)=>({id:`chat-${i}`,title,date:dateAgo([0,1,3,5][i]),user:users[i],messages:[{id:`message-${i}`,question:chatQuestions[i],answer:demoAnswer(chatQuestions[i])}]}));
export const rejectedPrompt = "What is the company's unreleased product roadmap?";
const recentCounts = [29,38,34,47,42,56,54,66,61,78,73,97,88,110];
const dailyCounts = [...recentCounts.reverse(),34,39,47,54,56,67,55,65,69,63,61,73,65,68,74,79,...Array.from({length:60},(_,i)=>37+(i*7)%31)];
let eventNumber=0;
export const initialEvents:Event[]= dailyCounts.flatMap((count,day)=>Array.from({length:count},()=>{
  const i=eventNumber++;
  const rejected=i%39===0;
  const review=!rejected && i%151===0;
  const question=rejected?(i%2?rejectedPrompt:"What is the CEO's personal phone number?"):review?chatQuestions[2]:prompts[i%4];
  return {id:`event-${i}`, question, user:users[(i+day)%4],date:dateAgo(day),answer:demoAnswer(question),latency:1.2+(i%9)*.15,retrieval:.22+(i%7)*.038,department:['People','Operations','Engineering','Finance','Legal'][(i+Math.floor(i/7))%5]};
}));
export const ruleLabels = ['Answer only using retrieved company documents','Require source citations','Reject unsupported claims','Reject unrelated questions','Require minimum evidence threshold','Display fallback response when evidence is insufficient'];
export const number = (n:number) => n.toLocaleString('en-US');
export const rate = (n:number,total:number) => total ? (100*n/total).toFixed(1) : '0.0';
