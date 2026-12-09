// 保留宿主的导入路径，客户端与宿主共用同一套脱敏规则。
export { maskSecret, redactKeys, redactText, redactLogText, truncateMessage } from '../shared/redaction';
