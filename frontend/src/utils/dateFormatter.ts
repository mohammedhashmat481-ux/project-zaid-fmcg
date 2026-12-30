const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

const formatDmyIST = (ms: number): string => {
  const ist = new Date(ms + IST_OFFSET_MS);
  const day = String(ist.getUTCDate()).padStart(2, '0');
  const month = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const year = ist.getUTCFullYear();
  return `${day}/${month}/${year}`;
};

export const formatDate = (dateInput: any): string => {
  if (!dateInput) return '';

  if (typeof dateInput === 'number' && Number.isFinite(dateInput) && dateInput > 20000 && dateInput < 75000) {
    return formatDmyIST(Math.round((dateInput - 25569) * 86400 * 1000));
  }

  if (typeof dateInput === 'string') {
    // Strip __raw__ prefix if present
    const cleanInput = dateInput.replace(/^__raw__/, '').trim();

    // Excel serial stored as string
    if (/^\d{5}(\.\d+)?$/.test(cleanInput)) {
      const num = Number(cleanInput);
      if (num > 20000 && num < 75000) {
        return formatDmyIST(Math.round((num - 25569) * 86400 * 1000));
      }
    }

    // Matches YYYY-MM-DD
    if (/^\d{4}-\d{2}-\d{2}$/.test(cleanInput)) {
      const [year, month, day] = cleanInput.split('-');
      return `${day}/${month}/${year}`;
    }
    // Matches ISO Datetime YYYY-MM-DDTHH:mm:ss... -> ALWAYS format in IST (Asia/Kolkata)
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(cleanInput)) {
      const ms = Date.parse(cleanInput);
      if (!isNaN(ms)) {
        return formatDmyIST(ms);
      }
    }
    // If it's already in DD/MM/YYYY or DD/MM/YY
    if (/^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(cleanInput)) {
      return cleanInput;
    }
    return cleanInput;
  }

  if (dateInput instanceof Date) {
    const ms = dateInput.getTime();
    if (!isNaN(ms)) {
      return formatDmyIST(ms);
    }
  }

  return String(dateInput);
};
