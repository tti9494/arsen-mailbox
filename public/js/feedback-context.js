import { el } from "./dom.js?v=2.3.0";

export const screenNames = new Map(Object.entries({
  home:'홈페이지', 'ai-assistants':'AI 비서 비교표', setup:'설치 가이드', community:'우편함 공개 현황판',
  mailbox:'우편함', 'apply-join':'모임·강의 신청', 'apply-yoonbot':'윤봇 주문·안내', invites:'초대장 허브',
  launcher:'런처', prompts:'프롬프트 자료실', detail:'상세페이지 제작기', dashboard:'운영 대시보드', other:'기타'
}));
const attachmentLimits = new Map([
  ["feedback_daily", "오늘의 제보 첨부 건수 한도"],
  ["feedback_storage", "제보 첨부 저장 공간 한도"],
  ["site_daily", "오늘의 우편함 전체 이미지 건수 한도"],
  ["site_storage", "우편함 전체 이미지 저장 공간 한도"],
]);
export function attachmentNotice(reason) {
  if (reason === "disabled") return "스크린샷 첨부가 일시 중지되어 이미지를 저장하지 않았습니다.";
  return attachmentLimits.has(reason) ? attachmentLimits.get(reason) + "에 도달해 이미지를 저장하지 않았습니다 (429)." : "";
}
export const keyWarning = '접속 정보가 포함된 것 같아요. 키나 열쇠 링크를 지우고 다시 보내 주세요.';
// Mirror the mailbox policy before sending so the corresponding field can receive focus.
const keyPattern = new RegExp(
  [
    String.raw`-----BEGIN .*PRIVATE KEY-----`,
    String.raw`\b(?:sk-[A-Za-z0-9_-]{12,}|ya29\.[A-Za-z0-9_-]+)`,
    String.raw`\bBearer\s+\S+`,
    String.raw`(?:password|비밀번호|주민등록번호|계좌번호)\s*[:=]`,
    String.raw`\b[0-9]{6}[- ]?[1-4][0-9]{6}\b`,
    String.raw`(?:비밀번호|비번|암호|\bpassword|\bpasswd|\bpw)\s*(?:는|은|:|=|is)?\s*(?=\S*[0-9!@#$%^&*])[A-Za-z0-9!@#$%^&*_.+-]{4,}`,
    String.raw`(?:인증\s*(?:번호|코드)|확인\s*코드|보안\s*코드|\botp|verification\s*code|auth(?:entication)?\s*code)\D{0,12}\d{4,8}`,
    String.raw`\bAKIA[0-9A-Z]{16}\b`,
    String.raw`\bgh[pousr]_[A-Za-z0-9]{20,}`,
    String.raw`\bxox[abprs]-[A-Za-z0-9-]{10,}`,
    String.raw`\bAIza[0-9A-Za-z_-]{30,}`,
    String.raw`\bam[kotsrig]_[A-Za-z0-9_-]{20,}`,
  ].join("|"),
  "iu",
);
export const sensitive = text => keyPattern.test(text) || /[?#&](?:k|key|token|invite|code)=[^\s&#]+/i.test(text);

function blobFrom(data) {
  return new Blob([Uint8Array.fromBase64(data)], {type:'image/png'});
}
export function imageControl() {
  const file = el('input', {type:'file', accept:'image/png', id:'feedback-image'});
  const preview = el('img', {alt:'선택한 스크린샷 미리보기', width:220, hidden:true});
  const info = el('p', {role:'status'});
  const remove = el('button', {type:'button',className:'btn',text:'이미지 제거',hidden:true});
  let encoded, sequence = 0, objectUrl;
  function clear() {
    sequence++;
    file.value='';
    file.setCustomValidity('');
    encoded=undefined;
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    preview.removeAttribute('src');
    preview.hidden=remove.hidden=true;
    info.textContent='';
  }
  file.addEventListener('change',async () => {
    const picked=file.files[0];
    clear();
    const current=sequence;
    if (!picked) return;
    file.setCustomValidity('이미지를 확인 중입니다.');
    try {
      if (picked.type!=='image/png'||picked.size>131072) throw Error();
      const bitmap=await createImageBitmap(picked);
      const valid=bitmap.width<=1280 && bitmap.height<=1280;
      bitmap.close();
      if (!valid) throw Error();
      const data=new Uint8Array(await picked.arrayBuffer());
      if (current!==sequence) return;
      encoded=data.toBase64(); objectUrl=URL.createObjectURL(picked);
      preview.src=objectUrl;
      preview.hidden=remove.hidden=false;
      file.setCustomValidity('');
    } catch {
      if (current!==sequence) return;
      info.textContent='PNG 형식, 128KB 이하, 가로·세로 1280px 이하의 RGB 스크린샷을 선택해 주세요.';
      file.setCustomValidity(info.textContent); remove.hidden=false;
    }
  });
  remove.addEventListener('click',clear);
  const element=el('div',{className:'field'},el('label',{for:file.id,text:'스크린샷 한 장 (선택)'}),file,
    el('p',{className:'field-hint',text:'RGB PNG · 128KB 이하 · 가로·세로 1280px 이하. 선택하기 전에 개인정보를 가려 주세요.'}),preview,remove,info);
  return {element,file,remove,clear,data:()=>encoded};
}
export function reportImage(report, request) {
  if (!report.has_image) {
    const text = attachmentNotice(report.attachment_excluded);
    return text ? el("p", { className: "field-hint", text }) : null;
  }
  const result=el('p',{role:'status'});
  const preview=el('img',{hidden:true,width:220,alt:'제보에 첨부한 스크린샷'});
  const open=el('button',{type:'button',className:'btn',text:'첨부 이미지 보기',onClick:async()=>{
    open.disabled=true;
    try {
      const {image_base64}=await request('/'+report.id+'/image');
      const url=URL.createObjectURL(blobFrom(image_base64));
      preview.onload=preview.onerror=()=>URL.revokeObjectURL(url);
      preview.src=url;preview.hidden=false;open.hidden=true;
    } catch { result.textContent='이미지를 열지 못했습니다.'; }
    finally { open.disabled=false; }
  }});
  return el('div',null,open,preview,result);
}
