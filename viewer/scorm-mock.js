// Lightweight in-memory SCORM 1.2 (window.API) & SCORM 2004 (window.API_1484_11) stub.
// Mounted on the viewer shell (window.parent of course iframe) so index_lms.html runs
// without "Unable to acquire LMS API" popups.

export function installScormMock() {
  const store12 = new Map([
    ['cmi.core.student_id', 'preview-user'],
    ['cmi.core.student_name', 'Preview User'],
    ['cmi.core.lesson_status', 'not attempted'],
    ['cmi.core.lesson_mode', 'normal'],
    ['cmi.core.credit', 'no-credit'],
    ['cmi.core.entry', 'ab-initio'],
    ['cmi.suspend_data', ''],
    ['cmi.core.lesson_location', ''],
  ]);

  const store2004 = new Map([
    ['cmi.learner_id', 'preview-user'],
    ['cmi.learner_name', 'Preview User'],
    ['cmi.completion_status', 'unknown'],
    ['cmi.success_status', 'unknown'],
    ['cmi.mode', 'normal'],
    ['cmi.credit', 'no-credit'],
    ['cmi.entry', 'ab-initio'],
    ['cmi.suspend_data', ''],
    ['cmi.location', ''],
  ]);

  if (!window.API) {
    window.API = {
      LMSInitialize: () => 'true',
      LMSFinish: () => 'true',
      LMSGetValue: (key) => (store12.has(key) ? store12.get(key) : ''),
      LMSSetValue: (key, val) => {
        store12.set(String(key), String(val ?? ''));
        return 'true';
      },
      LMSCommit: () => 'true',
      LMSGetLastError: () => '0',
      LMSGetErrorString: () => 'No error',
      LMSGetDiagnostic: () => '',
    };
  }

  if (!window.API_1484_11) {
    window.API_1484_11 = {
      Initialize: () => 'true',
      Terminate: () => 'true',
      GetValue: (key) => (store2004.has(key) ? store2004.get(key) : ''),
      SetValue: (key, val) => {
        store2004.set(String(key), String(val ?? ''));
        return 'true';
      },
      Commit: () => 'true',
      GetLastError: () => '0',
      GetErrorString: () => 'No error',
      GetDiagnostic: () => '',
    };
  }
}
