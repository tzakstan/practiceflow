/**
 * PracticeFlow Configuration
 * Flip USE_MOCK_DATA to false (or configure via in-app Settings) once Code.gs is deployed.
 */

export const DEFAULT_CONFIG = {
  USE_MOCK_DATA: true,
  APPS_SCRIPT_URL: '',
  API_SECRET_TOKEN: '',
  // Default PIN is "1234" (SHA-256). Change anytime inside Settings -> Privacy PIN.
  DEFAULT_PIN_HASH: '03ac674216f3e15c761ee1a5e255f067953623c8b388b4459e13f978d7c846f4',
  DEFAULT_CURRENCY: 'INR',
  DEFAULT_DURATION_MINS: 60,
  DURATION_PRESETS: [45, 50, 60, 90],
  // Quick-pick INR fee chips shown alongside the editable fee input
  FEE_PRESETS: [800, 1000, 1200, 1500, 2000, 2500],
  WHATSAPP_TEMPLATES: {
    reminder:
      'Hi {name}, warm reminder about your counselling session scheduled for {date} at {time} ({mode}). Looking forward to speaking with you.',
    followup:
      'Hi {name}, just checking in gently regarding your recent counselling enquiry. Let me know if you would like to schedule an introductory call or session.',
    feeReminder:
      'Hi {name},\n\nHere is a summary of your pending counselling session fees:\n\n{items}\n\n*Total Amount Due: {total}*\n\nPlease share a confirmation once completed. Thank you!',
  },
  practiceProfile: {
    name: '[Counsellor / Practice Name]',
    qualifications: '[Qualifications / Title]',
    phone: '',
    email: '',
    city: '',
    signatoryName: '',
    footerNote: 'This is a computer-generated receipt and does not require a physical signature.',
  },
};

const SETTINGS_KEY = 'practiceflow_settings_v1';

export function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) {
      return structuredCloneSettings(DEFAULT_CONFIG);
    }
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULT_CONFIG,
      ...parsed,
      WHATSAPP_TEMPLATES: {
        ...DEFAULT_CONFIG.WHATSAPP_TEMPLATES,
        ...(parsed.WHATSAPP_TEMPLATES || {}),
      },
      practiceProfile: {
        ...DEFAULT_CONFIG.practiceProfile,
        ...(parsed.practiceProfile || {}),
      },
    };
  } catch {
    return structuredCloneSettings(DEFAULT_CONFIG);
  }
}

export function saveSettings(nextSettings) {
  const merged = {
    ...DEFAULT_CONFIG,
    ...nextSettings,
    WHATSAPP_TEMPLATES: {
      ...DEFAULT_CONFIG.WHATSAPP_TEMPLATES,
      ...(nextSettings.WHATSAPP_TEMPLATES || {}),
    },
    practiceProfile: {
      ...DEFAULT_CONFIG.practiceProfile,
      ...(nextSettings.practiceProfile || {}),
    },
  };
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(merged));
  return merged;
}

function structuredCloneSettings(cfg) {
  return {
    ...cfg,
    FEE_PRESETS: [...cfg.FEE_PRESETS],
    WHATSAPP_TEMPLATES: { ...cfg.WHATSAPP_TEMPLATES },
    practiceProfile: { ...cfg.practiceProfile },
  };
}
