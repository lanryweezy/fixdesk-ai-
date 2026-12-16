export type SupportedLanguage = 'en' | 'fr' | 'es' | 'pcm' | 'yo' | 'de' | 'pt';

export interface LanguageDetection {
  code: SupportedLanguage;
  name: string;
  confidence: number;
}

const LANGUAGE_PATTERNS: Array<{ code: SupportedLanguage; name: string; re: RegExp }> = [
  {
    code: 'pcm',
    name: 'Nigerian Pidgin',
    re: /\b(abeg|wahala|no dey|dey work|e no|wetin|how far|na wa|no gree|don spoil|my system no)\b/i,
  },
  {
    code: 'yo',
    name: 'Yoruba',
    re: /\b(bawo|e joo|ẹ jọọ|kò ṣiṣẹ|ko sise|iranlowo|ìrànlọ́wọ́|kọmputa|ẹ ṣe)\b/i,
  },
  {
    code: 'fr',
    name: 'French',
    re: /\b(bonjour|merci|mon ordinateur|mot de passe|ne fonctionne pas|probl[eè]me|connexion|r[eé]seau|imprimante|s'il vous pla[iî]t)\b/i,
  },
  {
    code: 'es',
    name: 'Spanish',
    re: /\b(hola|gracias|mi computadora|contrase[nñ]a|no funciona|problema|conexi[oó]n|impresora|correo|por favor)\b/i,
  },
  {
    code: 'de',
    name: 'German',
    re: /\b(hallo|danke|mein computer|passwort|funktioniert nicht|netzwerk|drucker|bitte|hilfe)\b/i,
  },
  {
    code: 'pt',
    name: 'Portuguese',
    re: /\b(ol[aá]|obrigado|meu computador|senha|n[aã]o funciona|impressora|conex[aã]o|ajuda|por favor)\b/i,
  },
];

export function detectLanguage(text: string): LanguageDetection {
  const sample = (text || '').trim();
  if (!sample) return { code: 'en', name: 'English', confidence: 1.0 };
  for (const rule of LANGUAGE_PATTERNS) {
    const matches = sample.match(new RegExp(rule.re.source, 'gi'));
    if (matches && matches.length > 0) {
      return {
        code: rule.code,
        name: rule.name,
        confidence: Math.min(0.98, 0.72 + matches.length * 0.1),
      };
    }
  }
  return { code: 'en', name: 'English', confidence: 0.9 };
}

export function localizedGreeting(code: SupportedLanguage, firstName: string): string {
  switch (code) {
    case 'fr':
      return `Bonjour ${firstName}`;
    case 'es':
      return `Hola ${firstName}`;
    case 'de':
      return `Hallo ${firstName}`;
    case 'pt':
      return `Ola ${firstName}`;
    case 'pcm':
      return `How far ${firstName}`;
    case 'yo':
      return `Bawo ni ${firstName}`;
    default:
      return `Hi ${firstName}`;
  }
}

export function localizedEscalationFooter(
  code: SupportedLanguage,
  ticketId: string,
  techName: string
): string {
  switch (code) {
    case 'fr':
      return `J'ai escalade le ticket ${ticketId} vers ${techName} (support IT) avec tout le contexte.`;
    case 'es':
      return `He escalado el ticket ${ticketId} a ${techName} (soporte IT) con todo el contexto.`;
    case 'de':
      return `Ich habe Ticket ${ticketId} mit dem vollstaendigen Kontext an ${techName} (IT-Support) eskaliert.`;
    case 'pt':
      return `Escalei o chamado ${ticketId} para ${techName} (suporte de TI) com todo o contexto.`;
    case 'pcm':
      return `I don carry ticket ${ticketId} give ${techName} (Human IT) with all details make dem help you sharp sharp.`;
    case 'yo':
      return `Mo ti fi tikẹti ${ticketId} ranṣẹ si ${techName} (ẹgbẹ IT) pẹlu gbogbo alaye.`;
    default:
      return `I've escalated ticket ${ticketId} directly to ${techName} with full context so you won't have to repeat yourself.`;
  }
}
