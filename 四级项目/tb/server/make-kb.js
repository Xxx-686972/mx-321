/* 用 adm-zip 生成两个知识库演示文件（标准 docx 格式）到 server/kb_seed/ */
const AdmZip = require('adm-zip');
const fs = require('fs');
const path = require('path');

function makeDocx(paragraphs) {
    const xmlParas = paragraphs.map(function (t) {
        return '<w:p><w:r><w:t>' + t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') + '</w:t></w:r></w:p>';
    }).join('');
    const zip = new AdmZip();
    zip.addFile('[Content_Types].xml', Buffer.from(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '</Types>'));
    zip.addFile('_rels/.rels', Buffer.from(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
        '</Relationships>'));
    zip.addFile('word/document.xml', Buffer.from(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
        '<w:body>' + xmlParas + '</w:body></w:document>'));
    return zip.toBuffer();
}

const outDir = path.join(__dirname, 'kb_seed');
if (!fs.existsSync(outDir)) fs.mkdirSync(outDir);

/* 知识库文件1：会员与钱包服务说明 */
fs.writeFileSync(path.join(outDir, '微博会员与钱包服务说明.docx'), makeDocx([
    '微博会员与钱包服务说明（客服知识库）',
    '一、会员价格：微博会员月卡8元/月；季卡25元/季（合每月约8.3元）；年卡88元/年（合每月约7.3元）。年卡开通后额外赠送12次个性皮肤更换特权。',
    '二、会员特权：会员用户享有红名特权、评论放心刷、微博置顶、专属会员标识、每天3次抽奖机会、浏览记录云同步等15项特权。',
    '三、开通方式：进入"我"-"微博会员"页面选择套餐开通；也可在"钱包"-"会员中心"开通。支持支付宝、微信支付、钱包余额三种支付方式。',
    '四、续费规则：连续包月会员可随时在会员页面关闭自动续费，关闭后当前周期内权益继续有效至到期日。',
    '五、退款规则：会员开通7天内未使用任何会员特权的，可申请全额退款；已使用特权的按剩余天数折算退款。',
    '六、钱包余额：钱包余额可用于支付会员、打赏博主、购买表情包。余额提现：单笔最低1元，每笔收取0.1%手续费（最低0.1元），每日提现上限5000元，一般2小时内到账。',
    '七、余额清零提醒：钱包红包类余额有效期为领取后30天，到期未使用将自动清零，系统会在到期前3天发送通知提醒。',
]));

/* 知识库文件2：社区规则与热搜机制 */
fs.writeFileSync(path.join(outDir, '微博社区规则与热搜机制.docx'), makeDocx([
    '微博社区规则与热搜机制说明（客服知识库）',
    '一、热搜排名机制：热搜榜由算法综合计算生成，主要指标包括搜索量、讨论量、阅读量、原创互动量（转发+评论+点赞）等，每小时更新一次。榜单同时设有内容导向审核，违规内容会被下榜。',
    '二、热搜广告位：热搜榜第3、6位为商业推广位，带有"商"字标识，与自然热搜严格区分。',
    '三、社区公约：用户不得发布违法信息、人身攻击、恶意营销、谣言及未经授权的他人隐私内容。违规将按情节轻重处以删除内容、禁言7/15/30天、封号等处罚。',
    '四、信用分规则：每个用户初始信用分100分。发布不实信息扣10分，人身攻击扣5分，恶意营销扣20分。信用分低于60分将限制部分功能，可通过发布优质原创内容恢复。',
    '五、举报流程：在任意微博或评论右上角菜单选择"举报"，勾选违规类型并提交证据，社区专员将在24小时内处理，处理结果通过私信通知举报人。举报属实可获得信用分奖励。',
    '六、账号申诉：被误判禁言或封号的用户，可在登录页点击"账号申诉"提交材料，客服将在3个工作日内复核并通过短信告知结果。',
]));

console.log('已生成：', fs.readdirSync(outDir));
