import React, { useEffect, useState } from 'react';
import { useParams, useNavigate, Link, useLocation } from 'react-router-dom';
import { useQuery, useQueryClient, keepPreviousData } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import * as z from 'zod';
import * as Icons from 'lucide-react';
import { useModuleStore, FieldDefinition } from '../store/moduleStore';
import api, { FILE_BASE_URL } from '../services/api';
import { useToastStore } from '../store/toastStore';
import { useAuthStore } from '../store/authStore';
import { useThemeStore } from '../store/themeStore';
import { openAuthenticatedDocument } from '../utils/documentDownload';

// Normalization helper for bank names
const normalizeBankForSubmit = (bankName: string): string => {
  if (!bankName) return '';
  const name = bankName.trim().toLowerCase();
  if (name === 'sbi' || name === 'state bank of india') return 'state bank of india';
  return name;
};

// Universal phone / mobile extractor from any possible object shape
function extractLeadPhone(obj: any): string {
  if (!obj || typeof obj !== 'object') return '';
  const direct = obj.phone || obj.mobile || obj.contactNumber || obj.mobileNo || obj.name_contact_num || obj.contact_num || obj.contactNum || obj.contact || obj.phoneNumber || obj.phone_number || obj.mobile_no || obj.contact_number;
  if (direct && String(direct).trim() !== '' && String(direct).trim() !== 'N/A') {
    return String(direct).trim();
  }
  for (const key of Object.keys(obj)) {
    const cleanKey = key.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (
      cleanKey.includes('phone') ||
      cleanKey.includes('mobile') ||
      cleanKey.includes('contact') ||
      cleanKey.includes('cell') ||
      cleanKey === 'mob' ||
      cleanKey === 'tel'
    ) {
      const val = obj[key];
      if (val !== undefined && val !== null && String(val).trim() !== '' && String(val).trim() !== 'N/A') {
        return String(val).trim();
      }
    }
  }
  return '';
}

// Normalization helper for loan types
const normalizeLoanForSubmit = (loanType: string): string => {
  if (!loanType) return '';
  let type = loanType.trim().toLowerCase();
  if (type === 'lap' || type.includes('loan against property')) return 'loan against property';
  if (type.includes('salaried personal') || type === 'personal loan') return 'personal loan';
  if (type.endsWith(' loan') && !['personal loan', 'home loan', 'business loan'].includes(type)) {
    type = type.replace(/\s+loan$/, '').trim();
  }
  return type;
};

const INDIAN_STATES = [
  'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chhattisgarh', 'Goa', 'Gujarat', 'Haryana',
  'Himachal Pradesh', 'Jharkhand', 'Karnataka', 'Kerala', 'Madhya Pradesh', 'Maharashtra', 'Manipur',
  'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha', 'Punjab', 'Rajasthan', 'Sikkim', 'Tamil Nadu',
  'Telangana', 'Tripura', 'Uttar Pradesh', 'Uttarakhand', 'West Bengal', 'Delhi', 'Jammu and Kashmir', 'Chandigarh'
];

const getFallbackField = (name: string): FieldDefinition => {
  const map: Record<string, FieldDefinition> = {
    dataCode: { name: 'dataCode', label: 'DATA CODE', type: 'text', required: false, unique: false },
    status: { name: 'status', label: 'CURRENT STATUS', type: 'dropdown', required: true, unique: false, defaultValue: 'HOT LEADS' },
    caseDetails: { name: 'caseDetails', label: 'CASE DETAILS', type: 'text', required: true, unique: false },
    leadCategory: { name: 'leadCategory', label: 'LEAD CATEGORY', type: 'text', required: true, unique: false },
    loanType: { name: 'loanType', label: 'LOAN TYPE', type: 'dropdown', required: true, unique: false, defaultValue: 'SALARIED PERSONAL LOAN' },
    notes: { name: 'notes', label: 'REMARKS', type: 'rich-text', required: true, unique: false },
    budget: { name: 'budget', label: 'LOAN AMOUNT', type: 'currency', required: true, unique: false },
    assignedTo: { name: 'assignedTo', label: 'ASSIGN TO AGENT', type: 'dropdown', required: true, unique: false },
    source: { name: 'source', label: 'SOURCE', type: 'text', required: false, unique: false },
    businessPartner: { name: 'businessPartner', label: 'BUSINESS PARTNERS', type: 'dropdown', required: true, unique: false },
    psm: { name: 'psm', label: 'PSM', type: 'text', required: true, unique: false },
    assignToTeam: { name: 'assignToTeam', label: 'ASSIGN TO TEAM', type: 'dropdown', required: true, unique: false },
    followUpDate: { name: 'followUpDate', label: 'FOLLOW-UP DATE', type: 'date', required: true, unique: false },

    firstName: { name: 'firstName', label: 'FIRST NAME', type: 'text', required: true, unique: false },
    lastName: { name: 'lastName', label: 'LAST NAME', type: 'text', required: false, unique: false },
    company: { name: 'company', label: 'COMPANY NAME', type: 'text', required: false, unique: false },
    phone: { name: 'phone', label: 'MOBILE', type: 'phone', required: false, unique: false },
    email: { name: 'email', label: 'E-MAIL', type: 'email', required: false, unique: false },
    city: { name: 'city', label: 'CITY', type: 'text', required: false, unique: false },
    presentAddress: { name: 'presentAddress', label: 'PRESENT ADDRESS', type: 'rich-text', required: false, unique: false },
    pinCode: { name: 'pinCode', label: 'PINCODE', type: 'text', required: false, unique: false },
    state: { name: 'state', label: 'STATE', type: 'dropdown', required: false, unique: false },
    country: { name: 'country', label: 'COUNTRY', type: 'dropdown', required: false, unique: false, defaultValue: 'INDIA' },
    salary: { name: 'salary', label: 'SALARY', type: 'currency', required: false, unique: false }
  };
  return map[name] || { name, label: name, type: 'text', required: false, unique: false };
};

export default function RecordForm() {
  const { apiPath, id } = useParams<{ apiPath: string; id?: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const { activeModule, setActiveModuleByPath } = useModuleStore();
  const { showConfirm, showToast, showAlertModal } = useToastStore();
  const { user } = useAuthStore();
  const { branding } = useThemeStore();
  const isLeads = true; // Use light layout for all creation/edit forms

  const getLoggedInUserSafe = () => {
    if (user && (user.firstName || user.lastName || (user as any).name || (user as any).fullName || user.email)) {
      return user;
    }
    try {
      const stored = localStorage.getItem('user');
      if (stored) {
        const parsed = JSON.parse(stored);
        if (parsed && (parsed.firstName || parsed.lastName || parsed.name || parsed.fullName || parsed.email)) {
          return parsed;
        }
      }
    } catch (_) {}
    return user || null;
  };

  const getLoggedInCreatorName = () => {
    const u = getLoggedInUserSafe();
    if (!u) return '';
    return [u.firstName, u.lastName].filter(Boolean).join(' ') || u.name || u.fullName || u.email?.split('@')[0] || '';
  };

  const loggedInCreatorName = getLoggedInCreatorName();

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [formSchema, setFormSchema] = useState<any>(z.object({}));

  // Timeline / Comment / Attachments states for existing records
  const [timeline, setTimeline] = useState<any[]>([]);
  const [comments, setComments] = useState<any[]>([]);
  const [newComment, setNewComment] = useState('');
  const [documents, setDocuments] = useState<any[]>([]);
  const [uploadingDoc, setUploadingDoc] = useState(false);
  const [dynamicStatuses, setDynamicStatuses] = useState<string[]>([]);
  const [editingDocId, setEditingDocId] = useState<string | null>(null);
  const [editingDocName, setEditingDocName] = useState<string>('');
  const [bankPartnerMappings, setBankPartnerMappings] = useState<any[]>([]);
  const [psmAutoFilled, setPsmAutoFilled] = useState(false);
  const [psmWarningMessage, setPsmWarningMessage] = useState<string>('');
  const [conflictModal, setConflictModal] = useState<{
    isOpen: boolean;
    psmName: string;
    bankName: string;
    loanType: string;
  } | null>(null);
  const [bpDropdownOpen, setBpDropdownOpen] = useState(false);
  const [bpSearchQuery, setBpSearchQuery] = useState('');
  const [agentDropdownOpen, setAgentDropdownOpen] = useState(false);
  const [agentSearchQuery, setAgentSearchQuery] = useState('');
  const [allBanks, setAllBanks] = useState<string[]>([]);
  const [allLoanTypes, setAllLoanTypes] = useState<string[]>([]);
  const [allTeams, setAllTeams] = useState<string[]>([]);
  const [allUsers, setAllUsers] = useState<string[]>([]);
  const [rawUsersList, setRawUsersList] = useState<any[]>([]);
  const [originalCreatorSource, setOriginalCreatorSource] = useState<string>('');

  const isInitialLoadRef = React.useRef(true);

  // Master dependencies queries with shared cache keys for instantaneous form hydration
  const { data: cachedStatuses = [] } = useQuery<any[], Error, string[]>({
    queryKey: ['statuses'],
    queryFn: async () => {
      const res = await api.get('/statuses');
      return Array.isArray(res.data) ? res.data : [];
    },
    select: (data) => (Array.isArray(data) ? data.map((s: any) => s.name) : []),
    staleTime: 10 * 60 * 1000,
    placeholderData: keepPreviousData
  });

  const { data: cachedBP = [] } = useQuery({
    queryKey: ['master-bankingpartners'],
    queryFn: async () => (await api.get('/records/bankingpartners?limit=1000')).data?.records || [],
    staleTime: 60 * 1000,
    enabled: apiPath === 'leads',
    placeholderData: keepPreviousData
  });

  const { data: cachedBM = [] } = useQuery({
    queryKey: ['master-bankmasters'],
    queryFn: async () => (await api.get('/records/bankmasters?limit=1000')).data?.records || [],
    staleTime: 5 * 60 * 1000,
    enabled: apiPath === 'leads',
    placeholderData: keepPreviousData
  });

  const { data: cachedProducts = [] } = useQuery({
    queryKey: ['master-products'],
    queryFn: async () => (await api.get('/records/products?limit=1000')).data?.records || [],
    staleTime: 5 * 60 * 1000,
    enabled: apiPath === 'leads',
    placeholderData: keepPreviousData
  });

  const { data: cachedDepts = [] } = useQuery({
    queryKey: ['master-departments'],
    queryFn: async () => (await api.get('/records/departments?limit=1000')).data?.records || [],
    staleTime: 5 * 60 * 1000,
    enabled: apiPath === 'leads',
    placeholderData: keepPreviousData
  });

  const { data: cachedUsers = [] } = useQuery({
    queryKey: ['users-dropdown'],
    queryFn: async () => (await api.get('/auth/users?purpose=dropdown')).data || [],
    staleTime: 5 * 60 * 1000,
    placeholderData: keepPreviousData
  });

  useEffect(() => {
    if (cachedStatuses.length > 0) {
      setDynamicStatuses(cachedStatuses);
    }
  }, [cachedStatuses]);

  useEffect(() => {
    if (apiPath === 'leads') {
      setBankPartnerMappings(cachedBP);

      const customBanks = cachedBM.map((r: any) => r.data?.bankName).filter(Boolean);
      const mergedBanks = customBanks.map((b: string) => b.toUpperCase());
      if (mergedBanks.includes('STATE BANK OF INDIA') && !mergedBanks.includes('SBI')) {
        mergedBanks.unshift('SBI');
      }
      setAllBanks(mergedBanks);

      const dbLoanTypes = cachedProducts
        .map((r: any) => r.data?.name)
        .filter(Boolean)
        .map((b: string) => b.toUpperCase());
      if (dbLoanTypes.length > 0) {
        setAllLoanTypes(dbLoanTypes);
      } else {
        setAllLoanTypes(['SALARIED PERSONAL LOAN', 'BUSINESS LOAN', 'HOME LOAN', 'LAP']);
      }

      const dbTeams = cachedDepts
        .map((r: any) => r.data?.name)
        .filter(Boolean);
      if (dbTeams.length > 0) {
        setAllTeams(dbTeams);
      } else {
        setAllTeams(['Team A', 'Team B']);
      }

      const dbUsers = cachedUsers
        .map((u: any) => [u.firstName, u.lastName].filter(Boolean).join(' '))
        .filter(Boolean);
      setAllUsers(dbUsers);
      setRawUsersList(cachedUsers);
    }
  }, [apiPath, cachedBP, cachedBM, cachedProducts, cachedDepts, cachedUsers]);

  // Set isInitialLoadRef to false when loading goes from true to false
  useEffect(() => {
    let timer: any;
    if (!loading) {
      timer = setTimeout(() => {
        isInitialLoadRef.current = false;
      }, 300); // 300ms delay to make sure form values are fully loaded/reset
    } else {
      isInitialLoadRef.current = true;
    }
    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [loading]);

  // Set active module
  useEffect(() => {
    if (apiPath) {
      setActiveModuleByPath(apiPath);
    }
  }, [apiPath]);

  // Build schema and load existing record data
  useEffect(() => {
    if (!activeModule) return;

    // 1. Build dynamic Zod validation schema
    const schemaFields: Record<string, any> = {};

    let fieldsToProcess = activeModule.fields;
    if (apiPath === 'leads') {
      const allLeadFieldNames = [
        'dataCode', 'status', 'caseDetails', 'leadCategory', 'loanType', 'notes',
        'budget', 'assignedTo', 'source', 'businessPartner', 'psm', 'assignToTeam', 'followUpDate',
        'firstName', 'lastName', 'company', 'phone', 'email', 'city', 'presentAddress',
        'pinCode', 'state', 'country', 'salary'
      ];
      const mandatoryLeadFields = new Set([
        'status', 'loanType', 'budget', 'businessPartner', 'assignedTo', 'psm', 'firstName',
        'leadCategory', 'caseDetails', 'assignToTeam', 'followUpDate', 'notes'
      ]);
      fieldsToProcess = allLeadFieldNames.map(name => {
        const found = activeModule.fields.find(f => f.name === name);
        const base = found ? { ...found } : getFallbackField(name);
        if (mandatoryLeadFields.has(name)) {
          base.required = true;
        }
        return base;
      });
    }

    fieldsToProcess.forEach((field) => {
      // Don't validate formula fields in input schemas (they are backend calculated)
      if (field.type === 'formula') {
        schemaFields[field.name] = z.any().optional();
        return;
      }

      let zField: any;

      if (field.type === 'number' || field.type === 'currency' || field.name === 'budget' || field.name === 'salary') {
        zField = z.preprocess(
          (val) => (val === '' || val === undefined || val === null ? undefined : Number(val)),
          field.required 
            ? z.number({ required_error: `${field.label} is required.` }) 
            : z.number().optional()
        );
      } else if (field.required) {
        if (field.type === 'email') {
          zField = z.string().email('Invalid email address.');
        } else if (field.name === 'followUpDate') {
          zField = z.string().min(1, `${field.label} is required.`).refine(
            (val) => !val.startsWith('__raw__'),
            'Please enter a valid Follow-up Date (dd/mm/yyyy).'
          );
        } else {
          zField = z.string().min(1, `${field.label} is required.`);
        }
      } else {
        zField = z.string().optional().or(z.literal(''));
      }

      schemaFields[field.name] = zField;
    });

    setFormSchema(z.object(schemaFields));

    // 2. Load record if in edit mode
    if (id) {
      loadRecordData();
    } else {
      // Initialize default values
      const defaults: Record<string, any> = {};
      fieldsToProcess.forEach((f) => {
        if (f.defaultValue) defaults[f.name] = f.defaultValue;
      });
      defaults['country'] = 'INDIA';
      const activeCreator = getLoggedInCreatorName() || 'Telecaller';

      if (apiPath === 'leads') {
        defaults['source'] = activeCreator;
        if (!defaults['status']) {
          defaults['status'] = dynamicStatuses.includes('HOT LEAD') ? 'HOT LEAD' : (dynamicStatuses.includes('HOT LEADS') ? 'HOT LEADS' : 'HOT LEAD');
        }
        defaults['loanType'] = '';
        defaults['leadCategory'] = '';
      }
      
      // Merge values passed from campaign calling card
      const passedData = location.state || {};
      const finalDefaults: Record<string, any> = {
        ...defaults,
        ...passedData
      };

      let passedPhoneVal = '';

      // SOURCE is PERMANENTLY fixed to the user who creates the lead!
      if (apiPath === 'leads') {
        // 1. Data Code: preserve exactly from card
        const passedCode = passedData.dataCode || passedData.data_code || passedData.code;
        if (passedCode) {
          finalDefaults.dataCode = passedCode;
          finalDefaults.data_code = passedCode;
        }

        // 2. Firm Name / Company
        if (!finalDefaults.company) {
          finalDefaults.company = passedData.company || passedData.firmName || passedData.firm_name || passedData.companyName || '';
        }

        // 3. Customer Name / First Name / Last Name
        if (!finalDefaults.firstName && (passedData.firstName || passedData.customer || passedData.customerName || passedData.name || passedData.fullName)) {
          const rawName = String(passedData.firstName || passedData.customer || passedData.customerName || passedData.name || passedData.fullName).trim();
          const parts = rawName.split(' ');
          finalDefaults.firstName = parts[0] || '';
          if (!finalDefaults.lastName) {
            finalDefaults.lastName = parts.slice(1).join(' ') || '';
          }
        }

        // 4. Mobile / Phone - Universal Extractor
        passedPhoneVal = extractLeadPhone(passedData) || extractLeadPhone(location.state) || extractLeadPhone(finalDefaults) || '';
        if (passedPhoneVal) {
          finalDefaults.phone = passedPhoneVal;
          finalDefaults.mobile = passedPhoneVal;
          finalDefaults.contactNumber = passedPhoneVal;
        }

        // 5. Location / City / Address
        const loc = passedData.city || passedData.location || passedData.presentAddress || '';
        if (!finalDefaults.city) finalDefaults.city = loc;
        if (!finalDefaults.presentAddress) finalDefaults.presentAddress = passedData.presentAddress || loc;

        // 6. Assigned Agent
        if (!finalDefaults.assignedTo && (passedData.assignedTo || passedData.assignedToName)) {
          finalDefaults.assignedTo = passedData.assignedTo || passedData.assignedToName;
        }

        // 7. Case Details
        if (passedData.caseDetails) {
          finalDefaults.caseDetails = passedData.caseDetails;
        }

        // 8. Remarks / Notes
        if (!finalDefaults.notes && (passedData.notes || passedData.remarks)) {
          finalDefaults.notes = passedData.notes || passedData.remarks;
        }

        // 9. Lead Category: MUST BE COMPLETELY EMPTY by default when creating a lead!
        // User will type whatever custom category they want and save.
        finalDefaults.leadCategory = '';
        finalDefaults.lead_category = '';

        const rawLt = (passedData.loanType || '').toString().trim().toLowerCase();
        if (rawLt) {
          const availableLoanTypes = allLoanTypes.length > 0 ? allLoanTypes : ['SALARIED PERSONAL LOAN', 'BUSINESS LOAN', 'HOME LOAN', 'LAP'];
          const matchedLt = availableLoanTypes.find(lt => lt.trim().toLowerCase() === rawLt) ||
            (rawLt.includes('personal') || rawLt === 'pl' || rawLt.includes('salaried') ? availableLoanTypes.find(lt => lt.toUpperCase().includes('PERSONAL') || lt.toUpperCase().includes('SALARIED')) : null) ||
            (rawLt.includes('business') || rawLt === 'bl' ? availableLoanTypes.find(lt => lt.toUpperCase().includes('BUSINESS')) : null) ||
            (rawLt.includes('home') || rawLt === 'hl' ? availableLoanTypes.find(lt => lt.toUpperCase().includes('HOME')) : null) ||
            (rawLt.includes('lap') || rawLt.includes('property') ? availableLoanTypes.find(lt => lt.toUpperCase().includes('LAP')) : null);
          if (matchedLt) {
            finalDefaults.loanType = matchedLt;
          }
        }

        // 10. Status: Match exact option in dropdown (HOT LEADS vs WARM LEADS)
        if (passedData.status) {
          const isHot = String(passedData.status).toUpperCase().includes('HOT');
          const isWarm = String(passedData.status).toUpperCase().includes('WARM');
          if (isHot) {
            finalDefaults.status = dynamicStatuses.find(s => s.toUpperCase() === 'HOT LEADS') ||
              dynamicStatuses.find(s => s.toUpperCase().includes('HOT')) ||
              'HOT LEADS';
          } else if (isWarm) {
            finalDefaults.status = dynamicStatuses.find(s => s.toUpperCase() === 'WARM LEADS') ||
              dynamicStatuses.find(s => s.toUpperCase().includes('WARM')) ||
              'WARM LEADS';
          } else {
            finalDefaults.status = passedData.status;
          }
        }

        finalDefaults['source'] = activeCreator;

        // Brand new lead creation MUST NOT inherit call attempts or dial timestamps!
        if (!id) {
          delete finalDefaults.dialedAt;
          delete finalDefaults.callAttempts;
          finalDefaults.dialStatus = 'Yet To Call';
        }
      }
      
      reset(finalDefaults);
      if (passedPhoneVal) {
        setValue('phone', passedPhoneVal);
        setValue('mobile', passedPhoneVal);
      }
      if (!id) {
        setValue('leadCategory', '');
      }
      setLoading(false);
    }
  }, [activeModule, id, apiPath, user, location, dynamicStatuses, allLoanTypes]);

  const hydrateFormFromRecord = (recObj: any) => {
    const rawData = recObj.data instanceof Map
      ? Object.fromEntries(recObj.data)
      : (recObj.data || {});

    const recordValues = { ...rawData };

    if (!recordValues.firstName && recordValues.fullName) {
      const parts = String(recordValues.fullName).trim().split(' ');
      recordValues.firstName = parts[0] || '';
      recordValues.lastName = parts.slice(1).join(' ') || '';
    } else if (!recordValues.firstName && recordValues.customerName) {
      const parts = String(recordValues.customerName).trim().split(' ');
      recordValues.firstName = parts[0] || '';
      recordValues.lastName = parts.slice(1).join(' ') || '';
    } else if (!recordValues.firstName && recordValues.name) {
      const parts = String(recordValues.name).trim().split(' ');
      recordValues.firstName = parts[0] || '';
      recordValues.lastName = parts.slice(1).join(' ') || '';
    } else if (!recordValues.firstName && recordValues.leadName) {
      const parts = String(recordValues.leadName).trim().split(' ');
      recordValues.firstName = parts[0] || '';
      recordValues.lastName = parts.slice(1).join(' ') || '';
    }

    if (!recordValues.budget && recordValues.loanAmount) recordValues.budget = recordValues.loanAmount;
    if (!recordValues.company && (recordValues.companyName || recordValues.firmName)) recordValues.company = recordValues.companyName || recordValues.firmName;
    const loadedPhone = extractLeadPhone(recordValues);
    if (loadedPhone) {
      recordValues.phone = loadedPhone;
      recordValues.mobile = loadedPhone;
      recordValues.contactNumber = loadedPhone;
    }
    if (!recordValues.notes && recordValues.remarks) recordValues.notes = recordValues.remarks;
    if (!recordValues.businessPartner && (recordValues.bank || recordValues.bankName)) recordValues.businessPartner = recordValues.bank || recordValues.bankName;

    if (!recordValues.location) {
      recordValues.location = [recordValues.city, recordValues.state].filter(Boolean).join(', ') || recordValues.city || recordValues.presentAddress || '';
    }

    if (!recordValues.currency) {
      recordValues.currency = 'INR';
    }

    const creatorSource = recordValues.source || recordValues.creatorName || (recObj.createdBy as any)?.name || 'Super Admin';
    setOriginalCreatorSource(creatorSource);
    recordValues.source = creatorSource;

    reset(recordValues);
  };

  const loadRecordData = async () => {
    const preloaded = (location.state as any)?.preloadedRecord;
    const hasPreloaded = Boolean(preloaded && (String(preloaded._id || preloaded.id) === String(id)));

    if (hasPreloaded) {
      hydrateFormFromRecord(preloaded);
      setLoading(false);
    }

    try {
      // Load core record independently from documents/activities so the form opens immediately
      const recordPromise = hasPreloaded
        ? Promise.resolve({ data: preloaded })
        : api.get(`/records/${apiPath}/${id}`).then((res) => {
            hydrateFormFromRecord(res.data);
            setLoading(false);
            return res;
          });

      const [, docRes, activityRes] = await Promise.all([
        recordPromise,
        api.get('/documents', { params: { recordId: id } }).catch(() => ({ data: [] })),
        api.get(`/records/${apiPath}/${id}/activities`).catch(() => ({ data: [] }))
      ]);

      setDocuments(docRes.data || []);
      const fullTimeline = activityRes.data?.activities || activityRes.data || [];
      setTimeline(Array.isArray(fullTimeline) ? fullTimeline : (activityRes.data?.recentActivities?.filter((t: any) => t.recordId === id) || []));
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  const {
    register,
    handleSubmit,
    reset,
    watch,
    setValue,
    clearErrors,
    trigger,
    formState: { errors }
  } = useForm({
    resolver: zodResolver(formSchema),
    mode: 'onChange'
  });

  // Watch fields for conditional visibility evaluation
  const watchedValues = watch() || {};

  const filteredUsers = React.useMemo(() => {
    let list = rawUsersList.filter((u: any) => u.isActive !== false);
    const selectedTeam = watchedValues?.assignToTeam;
    if (selectedTeam) {
      const filtered = list.filter((u: any) => String(u.department || '').trim().toLowerCase() === selectedTeam.trim().toLowerCase());
      if (filtered.length > 0) {
        list = filtered;
      }
    }
    return list.map((u: any) => [u.firstName, u.lastName].filter(Boolean).join(' ')).filter(Boolean);
  }, [rawUsersList, watchedValues?.assignToTeam]);

  const recordName = apiPath === 'leads'
    ? `${watchedValues?.firstName || ''} ${watchedValues?.lastName || ''}`.trim()
    : watchedValues?.fullName || watchedValues?.companyName || watchedValues?.dealName || watchedValues?.title || '';

  // Auto-fill PSM when loanType + businessPartner are both selected
  useEffect(() => {
    if (loading || apiPath !== 'leads' || bankPartnerMappings.length === 0) return;
    const selectedLoanType = watchedValues?.loanType;
    const selectedBank = watchedValues?.businessPartner;
    
    if (!selectedLoanType || !selectedBank) {
      if (psmAutoFilled) {
        setValue('psm', '');
        setPsmAutoFilled(false);
      }
      setPsmWarningMessage('');
      return;
    }
    
    const targetLoan = normalizeLoanForSubmit(selectedLoanType);

    // Split selected banks (supports comma-separated string)
    const selectedBanksList = selectedBank.split(',').map((s: string) => s.trim()).filter(Boolean);

    let matchedPsm: string | null = null;
    let matchedBank: string | null = null;

    console.log('[Bank Partner Debug] Selected Banks List:', selectedBanksList, 'Loan Type:', targetLoan);

    const resolvedPsms: string[] = [];
    const unmappedBanks: string[] = [];

    // Find mapping for each selected bank
    for (const bank of selectedBanksList) {
      const targetBank = normalizeBankForSubmit(bank);
      const match = bankPartnerMappings.find((bp: any) => {
        const bpLoanType = bp.data?.loanType || bp.loanType;
        const bpBanks = (bp.data?.bank || bp.bank || '')
          .split(',')
          .map((s: string) => normalizeBankForSubmit(s));
        
        const bpNormLoan = normalizeLoanForSubmit(bpLoanType || '');
        
        return bpNormLoan === targetLoan && bpBanks.includes(targetBank);
      });

      if (match) {
        const psmVal = match.data?.psm || match.psm;
        if (psmVal) {
          if (!resolvedPsms.includes(psmVal)) {
            resolvedPsms.push(psmVal);
          }
        } else {
          unmappedBanks.push(bank);
        }
      } else {
        unmappedBanks.push(bank);
      }
    }

    if (resolvedPsms.length > 0) {
      const psmVal = resolvedPsms.join(', ').trim();
      setValue('psm', psmVal, { shouldValidate: true, shouldDirty: true, shouldTouch: true });
      clearErrors('psm');
      setPsmAutoFilled(true);
      if (unmappedBanks.length > 0) {
        setPsmWarningMessage(`No PSM has been assigned for: ${unmappedBanks.join(', ')} for this Loan Type. Please configure it in Settings → Bank Partner.`);
      } else {
        setPsmWarningMessage('');
      }
    } else {
      setValue('psm', '', { shouldValidate: true });
      setPsmAutoFilled(false);
      setPsmWarningMessage('No PSM has been assigned for any of the selected Banks and Loan Type. Please configure it in Settings → Bank Partner.');
    }
  }, [watchedValues.loanType, watchedValues.businessPartner, bankPartnerMappings, loading, setValue, clearErrors]);

  // Reactive error clearer whenever PSM is populated
  useEffect(() => {
    if (watchedValues.psm && String(watchedValues.psm).trim() !== '') {
      clearErrors('psm');
    }
  }, [watchedValues.psm, clearErrors]);

  useEffect(() => {
    if (Object.keys(errors).length > 0) {
      console.log('RecordForm Validation Errors:', errors);
    }
  }, [errors]);

  const onSubmitForm = async (formData: any) => {
    if (saving) return; // Prevent double submit
    setSaving(true);
    try {
      const data = { ...formData };

      // Fixed Lead Creator Name: source is permanently locked to whoever created the lead
      const activeCreator = getLoggedInCreatorName();
      const assignedPerson = (data.assignedTo && typeof data.assignedTo === 'object')
        ? `${data.assignedTo.firstName || ''} ${data.assignedTo.lastName || ''}`.trim()
        : (data.assignedTo || data.dialedBy || data.telecaller || '');

      const creatorOrAssignee = activeCreator || assignedPerson || 'Telecaller';

      if (apiPath === 'leads') {
        if (!id) {
          // New lead being created: permanently set source & creatorName to the actual creator
          data.source = creatorOrAssignee;
          data.creatorName = creatorOrAssignee;
          data.createdByName = creatorOrAssignee;
          data.isLeadCreated = true;
          data.leadCreated = true;
        } else {
          // Existing lead being edited: NEVER overwrite original creator! It remains fixed forever!
          const existingCreator = originalCreatorSource || formData.source || formData.creatorName || formData.createdByName;
          const safeCreator = existingCreator || creatorOrAssignee;
          data.source = safeCreator;
          data.creatorName = safeCreator;
          data.createdByName = safeCreator;
        }
      }

      // Auto-sync fullName, customerName, location, and currency
      if (data.firstName || data.lastName) {
        data.fullName = `${data.firstName || ''} ${data.lastName || ''}`.trim();
        data.customerName = data.fullName;
      }
      if (data.company) {
        data.companyName = data.company;
        data.firmName = data.company;
      }
      const formPhone = extractLeadPhone(data);
      if (formPhone) {
        data.phone = formPhone;
        data.mobile = formPhone;
        data.contactNumber = formPhone;
      }
      if (data.notes) {
        data.remarks = data.notes;
      }
      if (data.loanAmount || data.budget || data.amount) {
        const amt = data.loanAmount || data.budget || data.amount;
        data.loanAmount = amt;
        data.budget = amt;
        data.amount = amt;
      }
      if (data.loanType || data.product) {
        const lt = data.loanType || data.product;
        data.loanType = lt;
        data.product = lt;
      }
      if (data.businessPartner || data.bankPartner || data.bank || data.bankNames) {
        const b = data.businessPartner || data.bankPartner || data.bank || data.bankNames;
        data.bank = b;
        data.bankName = b;
        data.bankNames = b;
        data.bankPartner = b;
        data.businessPartner = b;
      }
      if (data.psm || data.psmName) {
        const p = data.psm || data.psmName;
        data.psm = p;
        data.psmName = p;
      }
      if (!data.location && (data.city || data.presentAddress || data.state)) {
        data.location = [data.city, data.state].filter(Boolean).join(', ') || data.city || data.presentAddress || '';
      }
      if (data.dataCode) {
        data.data_code = data.dataCode;
      } else if (data.data_code) {
        data.dataCode = data.data_code;
      }
      if (data.leadCategory !== undefined && data.leadCategory !== null) {
        data.lead_category = data.leadCategory;
      }
      if (!data.currency) {
        data.currency = 'INR';
      }

      if (id) {
        await api.put(`/records/${apiPath}/${id}`, data);
      } else {
        const fromCampaignLeadId = location.state?.fromCampaignLeadId;

        // Extract all selected business partners
        const rawPartners = data.businessPartner || data.bankPartner || data.bank || '';
        let partnerList: string[] = [];
        if (Array.isArray(rawPartners)) {
          partnerList = rawPartners.map((s: any) => String(s).trim()).filter(Boolean);
        } else if (typeof rawPartners === 'string') {
          partnerList = rawPartners.split(/[,;\n]+/).map((s: string) => s.trim()).filter(Boolean);
        } else if (rawPartners) {
          partnerList = [String(rawPartners).trim()].filter(Boolean);
        }
        const effectivePartners = partnerList.length > 0 ? partnerList : [''];

        // Resolve each partner's exact PSM so multi-bank / multi-PSM leads route to each PSM individually
        const resolvePsmForPartner = (partnerName: string): string => {
          const targetLoan = normalizeLoanForSubmit(data.loanType || location.state?.loanType || '');
          const targetBank = normalizeBankForSubmit(partnerName);
          if (!targetBank || bankPartnerMappings.length === 0) return '';
          const match = bankPartnerMappings.find((bp: any) => {
            const bpLoan = normalizeLoanForSubmit(bp.data?.loanType || bp.loanType || '');
            const bpBanks = (bp.data?.bank || bp.bank || '')
              .split(',')
              .map((s: string) => normalizeBankForSubmit(s));
            return (!targetLoan || bpLoan === targetLoan) && bpBanks.includes(targetBank);
          });
          return (match?.data?.psm || match?.psm || '').trim();
        };

        const partnerPsms = effectivePartners.map((p) => resolvePsmForPartner(p)).filter(Boolean);
        const hasMultipleDistinctPsms = new Set(partnerPsms.map((p) => p.toLowerCase())).size > 1;

        if (fromCampaignLeadId) {
          // If this lead was opened from a campaign, UPDATE the existing campaign lead with the first partner!
          const firstPartner = effectivePartners[0];
          const firstPsm = resolvePsmForPartner(firstPartner) || data.psm || location.state?.psm || '';
          const firstAssignee = (hasMultipleDistinctPsms && firstPsm) ? firstPsm : data.assignedTo;
          const finalStatus = data.status || location.state?.status || 'HOT LEADS';
          const loggedInName = user
            ? ([user.firstName, user.lastName].filter(Boolean).join(' ') || (user as any).name || (user as any).fullName || user.email?.split('@')[0])
            : 'Telecaller';
          const finalCaller = data.source || location.state?.source || loggedInName;

          const campaignNameVal = location.state?.campaignName || location.state?.campaign || location.state?.returnToCampaign || '';

          await api.put(`/records/leads/${fromCampaignLeadId}`, {
            ...data,
            ...(campaignNameVal ? { campaign: campaignNameVal, campaignName: campaignNameVal } : {}),
            businessPartner: firstPartner,
            bankPartner: firstPartner,
            bank: firstPartner,
            bankName: firstPartner,
            bankNames: firstPartner,
            status: finalStatus,
            dialStatus: finalStatus,
            dialedAt: new Date(),
            dialedBy: finalCaller,
            callerName: finalCaller,
            source: finalCaller,
            creatorName: finalCaller,
            createdByName: finalCaller,
            callAttempts: Math.max(1, (location.state?.callAttempts as number) || 1),
            isLeadCreated: true,
            leadCreated: true,
            assignedTo: firstAssignee,
            pipelineAssignedTo: firstAssignee,
            assignedToName: firstAssignee,
            assignToTeam: data.assignToTeam,
            pendingAt: data.assignToTeam,
            notes: data.notes || location.state?.notes || location.state?.remarks || '',
            remarks: data.notes || location.state?.notes || location.state?.remarks || '',
            caseDetails: data.caseDetails || location.state?.caseDetails || '',
            leadCategory: data.leadCategory || data.lead_category || location.state?.leadCategory || '',
            lead_category: data.leadCategory || data.lead_category || location.state?.leadCategory || '',
            loanAmount: data.budget || data.loanAmount || location.state?.amount || location.state?.budget || '',
            amount: data.budget || data.loanAmount || location.state?.amount || location.state?.budget || '',
            loanType: data.loanType || location.state?.loanType || location.state?.product || '',
            product: data.loanType || location.state?.loanType || location.state?.product || '',
            psm: firstPsm,
            psmName: firstPsm
          });

          // If multiple business partners were selected, create separate lead records for each additional partner!
          if (effectivePartners.length > 1) {
            for (let i = 1; i < effectivePartners.length; i++) {
              const partner = effectivePartners[i];
              const partnerPsm = resolvePsmForPartner(partner) || data.psm || location.state?.psm || '';
              const partnerAssignee = (hasMultipleDistinctPsms && partnerPsm) ? partnerPsm : data.assignedTo;
              await api.post(`/records/leads`, {
                ...data,
                ...(campaignNameVal ? { campaign: campaignNameVal, campaignName: campaignNameVal } : {}),
                businessPartner: partner,
                bankPartner: partner,
                bank: partner,
                bankName: partner,
                bankNames: partner,
                status: finalStatus,
                dialStatus: finalStatus,
                dialedAt: new Date(),
                dialedBy: finalCaller,
                callerName: finalCaller,
                callAttempts: Math.max(1, (location.state?.callAttempts as number) || 1),
                isLeadCreated: true,
                leadCreated: true,
                assignedTo: partnerAssignee,
                pipelineAssignedTo: partnerAssignee,
                assignedToName: partnerAssignee,
                assignToTeam: data.assignToTeam,
                pendingAt: data.assignToTeam,
                psm: partnerPsm,
                psmName: partnerPsm,
                source: finalCaller,
                creatorName: finalCaller,
                createdByName: finalCaller
              });
            }
          }
        } else {
          const freshDialPayload = {
            dialStatus: data.status || 'HOT LEADS',
            dialedAt: new Date(),
            dialedBy: creatorOrAssignee,
            callerName: creatorOrAssignee,
            callAttempts: 1,
            isLeadCreated: true,
            leadCreated: true,
            assignedToName: data.assignedToName || data.assignedTo,
            pendingAt: data.assignToTeam
          };
          // Fresh lead creation: if multiple business partners are selected, create a separate lead for each partner!
          if (effectivePartners.length > 1) {
            for (const partner of effectivePartners) {
              const partnerPsm = resolvePsmForPartner(partner) || data.psm || '';
              const partnerAssignee = (hasMultipleDistinctPsms && partnerPsm) ? partnerPsm : data.assignedTo;
              await api.post(`/records/${apiPath}`, {
                ...data,
                ...freshDialPayload,
                businessPartner: partner,
                bankPartner: partner,
                bank: partner,
                bankName: partner,
                bankNames: partner,
                psm: partnerPsm,
                psmName: partnerPsm,
                assignedTo: partnerAssignee,
                assignedToName: partnerAssignee,
                pipelineAssignedTo: partnerAssignee
              });
            }
          } else {
            await api.post(`/records/${apiPath}`, {
              ...data,
              ...freshDialPayload
            });
          }
        }
      }
      queryClient.invalidateQueries({ queryKey: ['records', apiPath] });
      queryClient.invalidateQueries({ queryKey: ['sidebar-leads'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-metrics'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-configured-statuses'] });
      queryClient.invalidateQueries({ queryKey: ['layout-configured-statuses'] });
      queryClient.invalidateQueries({ queryKey: ['campaign-matrix-report'] });
      queryClient.invalidateQueries({ queryKey: ['campaign-status-config'] });
      queryClient.invalidateQueries({ queryKey: ['campaigns-stats'] });
      queryClient.invalidateQueries({ queryKey: ['my-campaigns-list'] });

      const rawPartners = data.businessPartner || data.bankPartner || data.bank || '';
      let partnerList: string[] = [];
      if (Array.isArray(rawPartners)) {
        partnerList = rawPartners.map((s: any) => String(s).trim()).filter(Boolean);
      } else if (typeof rawPartners === 'string') {
        partnerList = rawPartners.split(/[,;\n]+/).map((s: string) => s.trim()).filter(Boolean);
      } else if (rawPartners) {
        partnerList = [String(rawPartners).trim()].filter(Boolean);
      }
      const createdCount = partnerList.length;

      showAlertModal({
        title: id 
          ? 'Saved Successfully' 
          : (createdCount > 1 
              ? `${createdCount} Leads Created Successfully` 
              : (location.state?.fromCampaignLeadId ? 'Lead Saved Successfully' : 'Created Successfully')),
        message: id 
          ? 'The record has been updated successfully.' 
          : (createdCount > 1 
              ? `${createdCount} separate leads have been generated successfully with unique lead numbers for each selected business partner.` 
              : 'The lead has been recorded successfully.'),
        type: 'success',
        onClose: () => {
          navigateBack();
        }
      });
    } catch (err: any) {
      const serverData = err.response?.data;
      let msg = serverData?.error || 'Failed to submit form.';
      if (serverData?.details && Array.isArray(serverData.details) && serverData.details.length > 0) {
        msg = `${msg}: ${serverData.details.join(' ')}`;
      }
      showToast(msg, 'error');
    } finally {
      setSaving(false);
    }
  };

  const navigateBack = () => {
    const returnCampaign = location.state?.returnToCampaign || location.state?.campaignName || location.state?.campaign;
    if (returnCampaign) {
      navigate(`/my-campaign?campaign=${encodeURIComponent(returnCampaign)}`, {
        state: {
          autoOpenCampaign: returnCampaign,
          returnTab: location.state?.returnTab,
          returnPage: location.state?.returnPage,
          returnPageSize: location.state?.returnPageSize
        }
      });
    } else if (location.state?.fromCampaignLeadId) {
      navigate('/my-campaign');
    } else if (location.state?.returnTo) {
      navigate(location.state.returnTo, {
        state: {
          returnPage: location.state.returnPage,
          returnSearch: location.state.returnSearch,
          focusLeadId: id || location.state.focusLeadId
        }
      });
    } else if (window.history.state && window.history.state.idx > 0) {
      navigate(-1);
    } else {
      navigate(`/modules/${apiPath}`);
    }
  };

  const handleCancelForm = () => {
    navigateBack();
  };

  // Upload Document
  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files || e.target.files.length === 0) return;
    const file = e.target.files[0];
    
    const formData = new FormData();
    formData.append('file', file);
    if (id) formData.append('recordId', id);

    setUploadingDoc(true);
    try {
      const res = await api.post('/documents/upload', formData, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
      setDocuments([res.data, ...documents]);
    } catch (err) {
      showToast('Failed to upload document.', 'error');
    } finally {
      setUploadingDoc(false);
    }
  };

  // Delete Document
  const handleDeleteDoc = (docId: string) => {
    showConfirm({
      title: 'Delete File',
      message: 'Are you sure you want to delete this file attachment?',
      onConfirm: async () => {
        try {
          await api.delete(`/documents/${docId}`);
          setDocuments(documents.filter((d) => d._id !== docId));
          showAlertModal({
            title: 'Deleted Successfully',
            message: 'The attached file has been permanently deleted.',
            type: 'success'
          });
        } catch (err) {
          showToast('Failed to delete file.', 'error');
        }
      }
    });
  };

  // Rename Document Submit
  const handleRenameDocSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingDocId || !editingDocName.trim()) return;
    try {
      const res = await api.put(`/documents/${editingDocId}`, { name: editingDocName });
      setDocuments(documents.map((d) => (d._id === editingDocId ? res.data : d)));
      showToast('Document renamed successfully.', 'success');
      setEditingDocId(null);
    } catch (err: any) {
      showToast(err.response?.data?.error || 'Failed to rename document.', 'error');
    }
  };

  const renderField = (field: FieldDefinition) => {
    // Evaluate Conditional Visibility
    if (field.conditionalVisibility) {
      const depValue = watchedValues?.[field.conditionalVisibility.dependsOnField];
      if (String(depValue || '').toLowerCase() !== field.conditionalVisibility.conditionValue.toLowerCase()) {
        return null;
      }
    }

    const inputBase = 'w-full h-11 px-4 text-xs font-semibold bg-white border border-[#EAE4DA] rounded-xl focus:outline-none focus:ring-4 focus:ring-[#17223B]/10 focus:border-[#17223B] transition-all text-[#111827] placeholder-slate-400';

    const labelClass = 'text-[11px] font-bold text-[#1F2937] uppercase tracking-wider block mb-1.5';

    if (field.name === 'source' && apiPath === 'leads') {
      return (
        <div key={field.name} className="space-y-1.5 text-left">
          <label className={labelClass}>
            {field.label}{field.required && <span className="text-rose-500 ml-0.5">*</span>}
          </label>
          <input
            type="text"
            readOnly
            placeholder={field.label}
            {...register(field.name)}
            className={`${inputBase} bg-slate-100/80 text-[#111827] font-semibold cursor-not-allowed border-[#EAE4DA]`}
          />
        </div>
      );
    }

    if (field.name === 'psm' && apiPath === 'leads') {
      const psmVal = watchedValues[field.name] || '';
      const lineCount = Math.max(1, psmVal.split(',').length);
      const calculatedRows = Math.min(6, lineCount);

      return (
        <div key={field.name} className="space-y-1.5 text-left">
          <label className={labelClass}>
            {field.label}{field.required && <span className="text-rose-500 ml-0.5">*</span>}
          </label>
          <textarea
            readOnly
            rows={calculatedRows}
            placeholder={field.label}
            {...register(field.name)}
            className="w-full px-4 py-2.5 text-xs font-semibold bg-slate-100/80 border border-[#EAE4DA] rounded-xl text-[#111827] focus:outline-none cursor-not-allowed resize-none transition-all duration-200"
          />
          {psmWarningMessage && (
            <p className="text-[11px] text-amber-600 font-bold mt-1 leading-normal">{psmWarningMessage}</p>
          )}
          {errors[field.name] && !String(watchedValues[field.name] || '').trim() && (
            <p className="text-[11px] text-rose-500 font-bold mt-1">{(errors[field.name]?.message as string)}</p>
          )}
        </div>
      );
    }

    if (field.name === 'businessPartner' && apiPath === 'leads') {
      const selectedVal = watchedValues[field.name] || '';
      const selectedList = selectedVal ? selectedVal.split(',').map((s: string) => s.trim()).filter(Boolean) : [];
      let opts = allBanks.length > 0 ? allBanks : field.options || [];

      const toggleBank = (bank: string) => {
        let newList: string[];
        if (selectedList.includes(bank)) {
          newList = selectedList.filter((x: string) => x !== bank);
        } else {
          newList = [...selectedList, bank];
        }
        setValue(field.name, newList.join(', '), { shouldValidate: true });
      };

      return (
        <div key={field.name} className="space-y-1.5 text-left relative">
          <label className={labelClass}>
            {field.label}{field.required && <span className="text-rose-500 ml-0.5">*</span>}
          </label>
          <div className="relative">
            <button
              type="button"
              onClick={() => setBpDropdownOpen(!bpDropdownOpen)}
              className={`${inputBase} flex items-center justify-between text-left`}
            >
              <span className={selectedList.length === 0 ? "text-slate-400 font-medium" : "text-slate-900 font-medium truncate pr-4"}>
                {selectedList.length === 0 ? '-Select Business Partners-' : selectedList.join(', ')}
              </span>
              <Icons.ChevronDown className="w-4 h-4 text-slate-500 flex-shrink-0" />
            </button>

            {/* Hidden input for react-hook-form integration */}
            <input type="hidden" {...register(field.name)} value={selectedVal} />

            {bpDropdownOpen && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setBpDropdownOpen(false)} />
                <div className="absolute top-full left-0 w-full mt-1.5 bg-white border border-slate-200 rounded-2xl shadow-2xl p-3 z-50 space-y-2 max-h-72 flex flex-col">
                  {/* Search Bar */}
                  <div className="relative">
                    <Icons.Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={bpSearchQuery}
                      onChange={(e) => setBpSearchQuery(e.target.value)}
                      placeholder={`Search out of ${opts.length} banks...`}
                      className="w-full pl-9 pr-8 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                      autoFocus
                    />
                    {bpSearchQuery && (
                      <button
                        type="button"
                        onClick={() => setBpSearchQuery('')}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                      >
                        <Icons.X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>

                  {/* Quick Action Bar */}
                  <div className="flex items-center justify-between border-b border-slate-100 pb-1.5 px-1 text-[11px] font-bold">
                    <span className="text-slate-400">
                      {opts.filter(b => b.toLowerCase().includes(bpSearchQuery.toLowerCase())).length} Banks Found
                    </span>
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => {
                          const filtered = opts.filter(b => b.toLowerCase().includes(bpSearchQuery.toLowerCase()));
                          const combined = Array.from(new Set([...selectedList, ...filtered]));
                          setValue(field.name, combined.join(', '), { shouldValidate: true });
                        }}
                        className="text-emerald-600 hover:text-emerald-800"
                      >
                        Select All
                      </button>
                      <button
                        type="button"
                        onClick={() => setValue(field.name, '', { shouldValidate: true })}
                        className="text-rose-500 hover:text-rose-700"
                      >
                        Clear All
                      </button>
                    </div>
                  </div>

                  {/* Scrollable list */}
                  <div className="space-y-1 overflow-y-auto pr-1 flex-1 max-h-48">
                    {(() => {
                      const filteredOpts = opts.filter(b => b.toLowerCase().includes(bpSearchQuery.toLowerCase()));
                      if (filteredOpts.length === 0) {
                        return (
                          <div className="py-4 text-center text-slate-400 text-xs font-medium">
                            No banks matching "{bpSearchQuery}"
                          </div>
                        );
                      }
                      return filteredOpts.map((opt) => {
                        const isChecked = selectedList.includes(opt);
                        return (
                          <button
                            key={opt}
                            type="button"
                            onClick={() => toggleBank(opt)}
                            className={`w-full flex items-center justify-between px-3 py-2 text-xs font-semibold rounded-xl text-left transition-all ${
                              isChecked
                                ? 'bg-emerald-500/10 text-emerald-800 font-bold'
                                : 'hover:bg-slate-50 text-slate-700'
                            }`}
                          >
                            <div className="flex items-center gap-2.5">
                              <div className={`w-4 h-4 rounded-md border flex items-center justify-center transition-all ${
                                isChecked
                                  ? 'bg-emerald-500 border-emerald-500 text-white shadow-sm'
                                  : 'border-slate-300 bg-white'
                              }`}>
                                {isChecked && <Icons.Check className="w-3 h-3 stroke-[3]" />}
                              </div>
                              <span>{opt}</span>
                            </div>
                            {isChecked && (
                              <span className="text-[10px] font-bold text-emerald-600 bg-emerald-100 px-1.5 py-0.5 rounded">
                                Selected
                              </span>
                            )}
                          </button>
                        );
                      });
                    })()}
                  </div>
                </div>
              </>
            )}
          </div>
          {errors[field.name] && (
            <p className="text-[11px] text-rose-550 font-bold mt-1">{(errors[field.name]?.message as string)}</p>
          )}
        </div>
      );
    }

    if (field.name === 'assignedTo' && apiPath === 'leads') {
      return (
        <div key={field.name} className="space-y-1.5 text-left">
          <label className={labelClass}>
            {field.label}{field.required && <span className="text-rose-500 ml-0.5">*</span>}
          </label>
          <select {...register(field.name)} className={inputBase}>
            <option value="" className="bg-white text-slate-500 font-semibold">-Select Agent-</option>
            {filteredUsers.map((userOpt) => (
              <option key={userOpt} value={userOpt} className="bg-white text-[#111827] font-bold">
                {userOpt}
              </option>
            ))}
          </select>
          {errors[field.name] && (
            <p className="text-[11px] text-rose-550 font-bold mt-1">{(errors[field.name]?.message as string)}</p>
          )}
        </div>
      );
    }

    switch (field.type) {
      case 'dropdown': {
        let opts = field.options || [];
        
        if (field.name === 'status' && dynamicStatuses.length > 0) {
          opts = dynamicStatuses;
        } else if (field.name === 'loanType' && apiPath === 'leads' && allLoanTypes.length > 0) {
          opts = allLoanTypes;
        } else if (field.name === 'assignToTeam' && apiPath === 'leads' && allTeams.length > 0) {
          opts = allTeams;
        }

        if (field.name === 'source') {
          const loggedInName = user ? [user.firstName, user.lastName].filter(Boolean).join(' ') || user.email.split('@')[0] : '';
          if (loggedInName && !opts.includes(loggedInName)) {
            opts = [loggedInName, ...opts];
          }
          const passedSource = location.state?.source;
          if (passedSource && !opts.includes(passedSource)) {
            opts = [passedSource, ...opts];
          }
        }
        return (
          <div key={field.name} className="space-y-1.5 text-left">
            <label className={labelClass}>
              {field.label}{field.required && <span className="text-rose-500 ml-0.5">*</span>}
            </label>
            <select {...register(field.name)} className={inputBase}>
              {field.name !== 'country' && (
                <option value="" className="bg-white text-slate-500 font-semibold">-Select One-</option>
              )}
              {opts?.map((opt) => (
                <option key={opt} value={opt} className="bg-white text-[#111827] font-bold">
                  {opt}
                </option>
              ))}
            </select>
            {errors[field.name] && (
              <p className="text-[11px] text-rose-550 font-bold mt-1">{(errors[field.name]?.message as string)}</p>
            )}
          </div>
        );
      }

      case 'checkbox':
        return (
          <div key={field.name} className="flex items-center gap-2.5 text-left pt-6">
            <input
              type="checkbox"
              {...register(field.name)}
              className={isLeads 
                ? "rounded border-slate-300 bg-white text-emerald-600 focus:ring-0 focus:ring-offset-0 w-5 h-5 cursor-pointer"
                : "rounded border-slate-700 bg-slate-950 text-emerald-500 focus:ring-0 focus:ring-offset-0 w-5 h-5 cursor-pointer"}
            />
            <label className={isLeads 
              ? "text-xs md:text-[13px] font-bold text-slate-700 select-none cursor-pointer"
              : "text-xs md:text-[13px] font-bold text-slate-200 select-none cursor-pointer"}>
              {field.label}
            </label>
          </div>
        );

      case 'rich-text':
        return (
          <div key={field.name} className="space-y-1.5 text-left col-span-1 md:col-span-2 lg:col-span-4">
            <label className={labelClass}>{field.label}</label>
            <textarea
              rows={3}
              {...register(field.name)}
              placeholder={field.label}
              className={inputBase}
            />
          </div>
        );

      case 'formula':
        return (
          <div key={field.name} className="space-y-1.5 text-left">
            <label className={isLeads 
              ? "block text-xs md:text-[13px] font-bold text-slate-500 uppercase tracking-wider mb-2"
              : "block text-xs md:text-[13px] font-bold text-slate-400 uppercase tracking-wider mb-2"}>{field.label} (Auto)</label>
            <input
              type="text"
              readOnly
              value={watchedValues?.[field.name] || 'Auto-Calculated'}
              className={isLeads
                ? "w-full px-4 py-3 text-sm bg-slate-100 border border-slate-200 rounded-xl text-slate-600 focus:outline-none cursor-not-allowed"
                : "w-full px-4 py-3 text-sm md:text-[15px] bg-slate-950/40 border border-slate-800 rounded-xl text-slate-450 focus:outline-none cursor-not-allowed"}
            />
          </div>
        );

      case 'date': {
        const storedVal = watchedValues?.[field.name] || '';
        const displayVal = (() => {
          if (!storedVal) return '';
          if (/^\d{4}-\d{2}-\d{2}$/.test(storedVal)) {
            const [y, m, d] = storedVal.split('-');
            return `${d}/${m}/${y}`;
          }
          return storedVal;
        })();

        const handleDateChange = (e: React.ChangeEvent<HTMLInputElement>) => {
          const raw = e.target.value;
          // Only allow digits and slashes
          let v = raw.replace(/[^\d/]/g, '');

          // Auto-insert slashes after dd and mm
          const digits = v.replace(/\//g, '');
          if (digits.length >= 4) {
            v = digits.slice(0, 2) + '/' + digits.slice(2, 4) + '/' + digits.slice(4, 8);
          } else if (digits.length >= 2) {
            v = digits.slice(0, 2) + '/' + digits.slice(2);
          }
          if (v.length > 10) v = v.slice(0, 10);

          // Store as yyyy-mm-dd when fully typed
          if (/^\d{2}\/\d{2}\/\d{4}$/.test(v)) {
            const [dd, mm, yyyy] = v.split('/');
            setValue(field.name, `${yyyy}-${mm}-${dd}`);
          } else {
            // Store the raw typed text temporarily so it stays visible
            setValue(field.name, v ? `__raw__${v}` : '');
          }
        };

        // For display: convert stored value or show raw typing
        const inputDisplay = (() => {
          if (storedVal.startsWith('__raw__')) return storedVal.replace('__raw__', '');
          return displayVal;
        })();
        const datePickerId = `date-picker-${field.name}`;

        return (
          <div key={field.name} className="space-y-1.5 text-left">
            <label className={labelClass}>
              {field.label}{field.required && <span className="text-rose-500 ml-0.5">*</span>}
            </label>
            <div className="relative">
              <input
                type="text"
                value={inputDisplay}
                onChange={handleDateChange}
                placeholder="dd/mm/yyyy"
                maxLength={10}
                className={`${inputBase} pr-10`}
                autoComplete="new-password"
              />
              {/* Hidden native date picker */}
              <input
                id={datePickerId}
                type="date"
                className="sr-only"
                value={/^\d{4}-\d{2}-\d{2}$/.test(storedVal) ? storedVal : ''}
                onChange={(e) => {
                  if (e.target.value) setValue(field.name, e.target.value);
                }}
                tabIndex={-1}
              />
              <button
                type="button"
                onClick={() => {
                  const el = document.getElementById(datePickerId) as HTMLInputElement | null;
                  if (el) { try { el.showPicker(); } catch { el.click(); } }
                }}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded hover:bg-slate-100 transition-colors"
              >
                <Icons.Calendar className="w-4 h-4 text-slate-400" />
              </button>
            </div>
            {errors[field.name] && (
              <p className="text-[11px] text-rose-550 font-bold mt-1">{(errors[field.name]?.message as string)}</p>
            )}
          </div>
        );
      }

      case 'currency': {
        const symbol = branding?.currency === 'USD' ? '$' : branding?.currency === 'EUR' ? '€' : branding?.currency === 'GBP' ? '£' : branding?.currency === 'AED' ? 'AED' : '₹';

        return (
          <div key={field.name} className="space-y-1.5 text-left">
            <label className={labelClass}>
              {field.label}{field.required && <span className="text-rose-500 ml-0.5">*</span>}
            </label>
            <div className="relative flex items-center">
              <input
                type="number"
                step="any"
                {...register(field.name)}
                placeholder={`Enter ${field.label.toLowerCase()} amount`}
                className={`${inputBase} pr-10 font-medium`}
                autoComplete="new-password"
              />
              <span className="absolute right-3.5 text-sm font-black text-slate-400 select-none pointer-events-none">
                {symbol}
              </span>
            </div>
            {errors[field.name] && (
              <p className="text-[11px] text-rose-550 font-bold mt-1">{(errors[field.name]?.message as string)}</p>
            )}
          </div>
        );
      }

      default: {
        if (field.name === 'budget' || field.name === 'salary') {
          const symbol = branding?.currency === 'USD' ? '$' : branding?.currency === 'EUR' ? '€' : branding?.currency === 'GBP' ? '£' : branding?.currency === 'AED' ? 'AED' : '₹';

          return (
            <div key={field.name} className="space-y-1.5 text-left">
              <label className={labelClass}>
                {field.label}{field.required && <span className="text-rose-500 ml-0.5">*</span>}
              </label>
              <div className="relative flex items-center">
                <input
                  type="number"
                  step="any"
                  {...register(field.name)}
                  placeholder={`Enter ${field.label.toLowerCase()} amount`}
                  className={`${inputBase} pr-10 font-medium`}
                  autoComplete="new-password"
                />
                <span className="absolute right-3.5 text-sm font-black text-slate-400 select-none pointer-events-none">
                  {symbol}
                </span>
              </div>
              {errors[field.name] && (
                <p className="text-[11px] text-rose-550 font-bold mt-1">{(errors[field.name]?.message as string)}</p>
              )}
            </div>
          );
        }

        if (field.name === 'source' && apiPath === 'leads') {
          const loggedInCreatorName = user 
            ? ([user.firstName, user.lastName].filter(Boolean).join(' ') || (user as any).name || (user as any).fullName || user.email?.split('@')[0])
            : 'Super Admin';
          const currentSourceVal = watch('source') || loggedInCreatorName;

          return (
            <div key={field.name} className="space-y-1.5 text-left">
              <div className="flex items-center justify-between">
                <label className={labelClass}>
                  {field.label}{field.required && <span className="text-rose-500 ml-0.5">*</span>}
                </label>
                <span className="text-[10px] font-bold text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/60 px-2 py-0.5 rounded uppercase tracking-wider border border-indigo-200/60 dark:border-indigo-800">
                  Lead Creator
                </span>
              </div>
              <div className="relative flex items-center">
                <input
                  type="text"
                  {...register(field.name)}
                  value={currentSourceVal}
                  readOnly
                  className={`${inputBase} bg-slate-50/90 dark:bg-slate-800/80 font-bold text-slate-800 dark:text-slate-100 cursor-not-allowed pr-9`}
                />
                <Icons.Lock className="w-4 h-4 text-slate-400 absolute right-3 pointer-events-none" />
              </div>
              {errors[field.name] && (
                <p className="text-[11px] text-rose-550 font-bold mt-1">{(errors[field.name]?.message as string)}</p>
              )}
            </div>
          );
        }

        return (
          <div key={field.name} className="space-y-1.5 text-left">
            <label className={labelClass}>
              {field.label}{field.required && <span className="text-rose-500 ml-0.5">*</span>}
            </label>
            <input
              type={field.type === 'number' ? 'number' : 'text'}
              {...register(field.name)}
              placeholder={field.label}
              className={inputBase}
              autoComplete="new-password"
            />
            {errors[field.name] && (
              <p className="text-[11px] text-rose-550 font-bold mt-1">{(errors[field.name]?.message as string)}</p>
            )}
          </div>
        );
      }
    }
  };

  // Group fields into Loan Details / Personal Details sections
  const groupFields = (fields: FieldDefinition[]) => {
    const loanDetailNames = [
      'source', 'loanType', 'budget', 'dataCode', 'businessPartner', 'psm', 'status', 'caseDetails', 'assignToTeam', 'assignedTo', 'followUpDate', 'notes'
    ];
    const personalNames = [
      'firstName', 'lastName', 'company', 'salary', 'phone', 'email', 'presentAddress', 'city', 'pinCode', 'state', 'country'
    ];

    const sections: { title: string; fields: FieldDefinition[] }[] = [];

    if (apiPath === 'leads') {
      const loanFields = fields.filter(f => loanDetailNames.includes(f.name));
      const persFields = fields.filter(f => personalNames.includes(f.name));
      const remaining = fields.filter(f => !loanDetailNames.includes(f.name) && !personalNames.includes(f.name) && f.name !== 'leadScore');

      // Map labels specifically for Leads module
      loanFields.forEach(f => {
        if (f.name === 'status') f.label = 'Current Status';
        if (f.name === 'budget') f.label = 'Loan Amount';
        if (f.name === 'assignedTo') f.label = 'Assign To Agent';
        if (f.name === 'leadScore') f.label = 'Data Code';
        if (f.name === 'notes') f.label = 'Remarks';
      });

      persFields.forEach(f => {
        if (f.name === 'company') f.label = 'Company Name';
        if (f.name === 'phone') f.label = 'Mobile';
        if (f.name === 'email') f.label = 'E-Mail';
      });

      // Maintain order to match the request layout:
      // Loan Details
      const orderedLoan = [
        loanFields.find(f => f.name === 'source'),
        loanFields.find(f => f.name === 'budget'),
        loanFields.find(f => f.name === 'loanType'),
        loanFields.find(f => f.name === 'businessPartner'),
        loanFields.find(f => f.name === 'psm'),
        loanFields.find(f => f.name === 'status'),
        loanFields.find(f => f.name === 'assignToTeam'),
        loanFields.find(f => f.name === 'assignedTo'),
        loanFields.find(f => f.name === 'followUpDate'),
        loanFields.find(f => f.name === 'dataCode'),
        loanFields.find(f => f.name === 'caseDetails'),
        loanFields.find(f => f.name === 'notes')
      ].filter(Boolean) as FieldDefinition[];

      // Personal Details
      const orderedPers = [
        persFields.find(f => f.name === 'firstName'),
        persFields.find(f => f.name === 'lastName'),
        persFields.find(f => f.name === 'company'),
        persFields.find(f => f.name === 'salary'),
        persFields.find(f => f.name === 'phone'),
        persFields.find(f => f.name === 'email'),
        persFields.find(f => f.name === 'presentAddress'),
        persFields.find(f => f.name === 'city'),
        persFields.find(f => f.name === 'pinCode'),
        persFields.find(f => f.name === 'state'),
        persFields.find(f => f.name === 'country')
      ].filter(Boolean) as FieldDefinition[];

      sections.push({ title: 'Loan Details', fields: orderedLoan });
      sections.push({ title: 'Personal Details', fields: orderedPers });

      if (remaining.length > 0) {
        sections.push({ title: 'Additional Details', fields: remaining });
      }
    } else {
      sections.push({ title: `${activeModule?.singularLabel || 'Record'} Details`, fields: fields });
    }

    return sections;
  };

  const renderAuditAndAttachments = () => (
    <>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mt-8">
        {/* Attachments panel */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-3xl p-6 shadow-sm text-left">
          <div className="flex justify-between items-center mb-4">
            <h4 className="text-[10px] font-extrabold text-slate-800 dark:text-white uppercase tracking-wider flex items-center gap-1.5">
              <Icons.Paperclip className="w-4 h-4 text-indigo-500" /> Attachments
            </h4>
            <label className="text-[10px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer flex items-center gap-1">
              {uploadingDoc ? (
                <Icons.Loader className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <>
                  <Icons.Plus className="w-3 h-3" /> Upload File
                </>
              )}
              <input type="file" onChange={handleFileUpload} className="hidden" />
            </label>
          </div>

          <div className="space-y-2">
            {documents.map((doc) => (
              <div key={doc._id} className="p-3 bg-slate-50/80 dark:bg-slate-800/80 rounded-xl border border-slate-200/80 dark:border-slate-700 flex items-center justify-between group">
                <div className="flex items-center gap-2.5 truncate">
                  <Icons.FileText className="w-4 h-4 text-indigo-500 flex-shrink-0" />
                  <div className="truncate text-left">
                    <button
                      type="button"
                      onClick={() => openAuthenticatedDocument(doc._id || doc.id, doc.name)}
                      className="text-xs font-bold text-slate-800 dark:text-white hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors cursor-pointer text-left"
                    >
                      {doc.name}
                    </button>
                    <span className="text-[10px] text-slate-400 block">
                      {(doc.size / 1024).toFixed(1)} KB • {new Date(doc.uploadedAt || doc.createdAt).toLocaleDateString()}
                    </span>
                  </div>
                </div>
                <div className="flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                  <button
                    type="button"
                    onClick={() => {
                      setEditingDocId(doc._id);
                      setEditingDocName(doc.name);
                    }}
                    className="p-1 text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-slate-100 dark:hover:bg-slate-700 rounded transition-colors cursor-pointer"
                    title="Rename file"
                  >
                    <Icons.Pencil className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteDoc(doc._id)}
                    className="p-1 text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/40 rounded transition-colors cursor-pointer"
                    title="Delete file"
                  >
                    <Icons.Trash className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
            {documents.length === 0 && (
              <div className="py-6 text-center text-xs text-slate-400 border border-dashed rounded-xl border-slate-200 dark:border-slate-700 font-medium">
                No files attached.
              </div>
            )}
          </div>
        </div>

        {/* Activity History panel */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-3xl p-6 shadow-sm text-left">
          <h4 className="text-[10px] font-extrabold text-slate-800 dark:text-white uppercase tracking-wider mb-4 flex items-center gap-1.5 border-b border-slate-100 dark:border-slate-800 pb-2">
            <Icons.History className="w-4 h-4 text-indigo-500" /> Activity History
          </h4>

          <div className="relative pl-4 border-l border-slate-100 dark:border-slate-800 space-y-4 max-h-[300px] overflow-y-auto">
            {timeline.map((item) => (
              <div key={item._id} className="relative text-left text-xs">
                <div className="absolute -left-[21px] top-1 w-2.5 h-2.5 rounded-full bg-indigo-500 ring-4 ring-white dark:ring-slate-900"></div>
                <p className="font-semibold text-slate-700 dark:text-slate-200">
                  {item.userId?.firstName} {item.userId?.lastName}
                </p>
                <p className="text-[10px] text-slate-400 mt-0.5">{item.type} change</p>
                {item.details?.fieldName && (
                  <p className="text-slate-600 dark:text-slate-300 mt-1">
                    Changed <span className="font-medium text-slate-700 dark:text-white">{item.details.fieldName}</span> from{' '}
                    <span className="font-semibold text-rose-500">{String(item.details.oldValue || 'None')}</span> to{' '}
                    <span className="font-semibold text-emerald-500">{String(item.details.newValue)}</span>.
                  </p>
                )}
              </div>
            ))}
            {timeline.length === 0 && (
              <div className="py-6 text-center text-xs text-slate-400 font-medium">
                No activity history yet.
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Premium Rename Document Modal */}
      {editingDocId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-sm">
          <div className="relative w-full max-w-sm bg-white border border-[#E8ECF4] rounded-[20px] shadow-xl p-6 space-y-4 text-left">
            <h3 className="text-xs font-extrabold text-slate-400 uppercase tracking-wider">Rename File Attachment</h3>
            <form onSubmit={handleRenameDocSubmit} className="space-y-4">
              <div>
                <label className="block text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1.5">New File Name</label>
                <input
                  type="text"
                  required
                  value={editingDocName}
                  onChange={(e) => setEditingDocName(e.target.value)}
                  className="w-full h-11 px-4 text-xs font-semibold bg-white border border-[#E8ECF4] rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/10 focus:border-indigo-500"
                />
              </div>
              <div className="flex gap-2.5 justify-end">
                <button
                  type="button"
                  onClick={() => setEditingDocId(null)}
                  className="btn-secondary-premium h-9 px-4 text-xs font-bold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn-primary-premium h-9 px-4 text-xs font-bold"
                >
                  Save
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );

  const renderLeadsForm = () => {
    const inputClass = "w-full h-10.5 px-3.5 text-xs font-semibold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl focus:outline-none focus:border-sky-500 focus:ring-2 focus:ring-sky-500/15 transition-all text-slate-800 dark:text-slate-100 placeholder:text-slate-400 placeholder:font-normal";
    const textareaClass = "w-full px-3.5 py-2.5 text-xs font-semibold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl focus:outline-none focus:border-sky-500 focus:ring-2 focus:ring-sky-500/15 transition-all text-slate-800 dark:text-slate-100 placeholder:text-slate-400 placeholder:font-normal resize-y";
    const labelClass = "text-xs font-bold text-slate-800 dark:text-slate-200 block mb-1.5 text-left";
    const statusOptions = dynamicStatuses.length > 0 ? dynamicStatuses : ['HOT LEAD', 'WARM LEADS', 'COLD LEADS'];
    const loanTypeOptions = allLoanTypes.length > 0 ? allLoanTypes : ['SALARIED PERSONAL LOAN', 'BUSINESS LOAN', 'HOME LOAN', 'LAP'];

    // Currency symbol
    const currencySymbol = branding?.currency === 'USD' ? '$' : branding?.currency === 'EUR' ? '€' : branding?.currency === 'GBP' ? '£' : branding?.currency === 'AED' ? 'AED' : '₹';

    // Business Partner multi-select state
    const selectedBpVal = watchedValues.businessPartner || '';
    const selectedBpList = selectedBpVal ? selectedBpVal.split(',').map((s: string) => s.trim()).filter(Boolean) : [];
    const bpOptions = allBanks.length > 0 ? allBanks : ['HDFC BANK', 'ICICI BANK', 'AXIS BANK', 'SBI', 'KOTAK MAHINDRA'];

    const toggleBank = (bank: string) => {
      let newList: string[];
      if (selectedBpList.includes(bank)) {
        newList = selectedBpList.filter((x: string) => x !== bank);
      } else {
        newList = [...selectedBpList, bank];
      }
      setValue('businessPartner', newList.join(', '), { shouldValidate: true });
    };

    // Assign To Agent multi-select state
    const selectedAgentVal = typeof watchedValues.assignedTo === 'string'
      ? watchedValues.assignedTo
      : Array.isArray(watchedValues.assignedTo)
      ? watchedValues.assignedTo.join(', ')
      : '';
    const selectedAgentList = selectedAgentVal
      ? selectedAgentVal.split(',').map((s: string) => s.trim()).filter(Boolean)
      : [];

    const toggleAgent = (agentName: string) => {
      let newList: string[];
      if (selectedAgentList.includes(agentName)) {
        newList = selectedAgentList.filter((x: string) => x !== agentName);
      } else {
        newList = [...selectedAgentList, agentName];
      }
      setValue('assignedTo', newList.join(', '), { shouldValidate: true });
      if (newList.length > 0) {
        clearErrors('assignedTo');
      }
    };

    // Date display & change handler
    const storedDate = watchedValues?.followUpDate || '';
    const displayDate = (() => {
      if (!storedDate) return '';
      if (storedDate.startsWith('__raw__')) return storedDate.replace('__raw__', '');
      if (/^\d{4}-\d{2}-\d{2}$/.test(storedDate)) {
        const [y, m, d] = storedDate.split('-');
        return `${d}/${m}/${y}`;
      }
      return storedDate;
    })();

    const handleDateChange = (e: React.ChangeEvent<HTMLInputElement>) => {
      const raw = e.target.value;
      let v = raw.replace(/[^\d/]/g, '');
      const digits = v.replace(/\//g, '');
      if (digits.length >= 4) {
        v = digits.slice(0, 2) + '/' + digits.slice(2, 4) + '/' + digits.slice(4, 8);
      } else if (digits.length >= 2) {
        v = digits.slice(0, 2) + '/' + digits.slice(2);
      }
      if (v.length > 10) v = v.slice(0, 10);

      if (/^\d{2}\/\d{2}\/\d{4}$/.test(v)) {
        const [dd, mm, yyyy] = v.split('/');
        setValue('followUpDate', `${yyyy}-${mm}-${dd}`, { shouldValidate: true });
      } else {
        setValue('followUpDate', v ? `__raw__${v}` : '', { shouldValidate: true });
      }
    };

    return (
      <div className="space-y-6 max-w-7xl mx-auto pb-28 text-left">
        {/* Top Breadcrumb */}
        <div className="flex items-center gap-2 text-xs font-bold text-slate-400 uppercase tracking-wider">
          <Icons.Layers className="w-3.5 h-3.5 text-indigo-500" />
          <Link to="/modules/leads" className="hover:text-indigo-600 transition-colors">
            LEADS
          </Link>
          <Icons.ChevronRight className="w-3.5 h-3.5 text-slate-400" />
          <span className="text-indigo-600 dark:text-indigo-400 font-bold">
            {id ? `EDIT LEAD: ${recordName}` : 'CREATE LEAD'}
          </span>
        </div>

        {/* Title Bar with Action Buttons */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-1">
          <div className="flex items-center gap-3.5">
            <button
              type="button"
              onClick={navigateBack}
              className="h-10 px-3.5 rounded-xl bg-white hover:bg-slate-50 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-200/90 dark:border-slate-700 text-xs font-bold flex items-center gap-1.5 shadow-3xs transition-all cursor-pointer flex-shrink-0"
              title="Go Back"
            >
              <Icons.ArrowLeft className="w-3.5 h-3.5 stroke-[2.5]" />
              <span>Back</span>
            </button>
            <div className="w-12 h-12 rounded-2xl bg-gradient-to-tr from-purple-600 via-indigo-600 to-indigo-700 text-white flex items-center justify-center shadow-md shadow-indigo-500/20 flex-shrink-0">
              <Icons.UserPlus className="w-6 h-6 stroke-[2.2]" />
            </div>
            <div>
              <div className="flex items-center gap-2.5">
                <h1 className="text-xl sm:text-2xl font-black text-slate-900 dark:text-white tracking-tight uppercase">
                  {id ? 'EDIT LEAD' : 'CREATE NEW LEAD'}
                </h1>
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-[#fffbeb] text-[#b45309] border border-[#fef3c7]">
                  <Icons.Flame className="w-3.5 h-3.5 text-amber-500 fill-amber-500" />
                  {watchedValues.status || 'HOT LEAD'}
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 font-medium mt-0.5">
                Fill in customer details, financial parameters, and loan options to generate a lead.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5 ml-auto sm:ml-0">
            <button
              type="button"
              onClick={handleCancelForm}
              className="h-10 px-4 bg-[#fff1f2] hover:bg-[#ffe4e6] text-[#e11d48] border border-[#fecdd3] rounded-xl text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <Icons.X className="w-3.5 h-3.5 stroke-[2.5]" />
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSubmit(onSubmitForm)}
              disabled={saving}
              className="h-10 px-5 bg-[#0284c7] hover:bg-[#0369a1] text-white rounded-xl text-xs font-bold shadow-md shadow-sky-500/20 flex items-center gap-2 transition-all cursor-pointer disabled:opacity-50"
            >
              {saving ? (
                <Icons.Loader className="w-4 h-4 animate-spin" />
              ) : (
                <Icons.CheckCircle2 className="w-4 h-4 stroke-[2.5]" />
              )}
              Save Lead
            </button>
          </div>
        </div>

        <form onSubmit={handleSubmit(onSubmitForm)} autoComplete="off" className="space-y-6">
          
          {/* ================= CARD 1: LOAN DETAILS ================= */}
          <div className={`bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-2xl shadow-xs overflow-visible relative transition-all ${(bpDropdownOpen || agentDropdownOpen) ? 'z-30' : 'z-10'}`}>
            {/* Top border bar */}
            <div className="h-1 w-full bg-[#1e293b] dark:bg-slate-700 rounded-t-2xl" />

            {/* Header */}
            <div className="px-6 py-4.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-xl bg-blue-50 dark:bg-blue-950/40 text-blue-600 dark:text-blue-400 flex items-center justify-center border border-blue-100/80 dark:border-blue-900/40 shadow-2xs">
                  <Icons.CircleDollarSign className="w-5 h-5 stroke-[2.2]" />
                </div>
                <div>
                  <h3 className="text-sm font-black text-slate-900 dark:text-white tracking-wider uppercase">
                    LOAN DETAILS
                  </h3>
                  <p className="text-xs text-slate-400 font-medium mt-0.5">
                    Financial requirements, bank mappings, agent assignment, and case status
                  </p>
                </div>
              </div>
              <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 bg-slate-100 dark:bg-slate-800 px-3 py-1 rounded-full uppercase tracking-wider">
                13 FIELDS
              </span>
            </div>

            {/* Card 1 Fields: 4 Columns Grid */}
            <div className="p-6 space-y-5">
              {/* Row 1: Data Code, Current Status *, Loan Type *, Loan Amount * */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
                {/* 1. Data Code */}
                <div className="space-y-1.5 text-left">
                  <label className={labelClass}>Data Code</label>
                  <input
                    type="text"
                    {...register('dataCode')}
                    placeholder="Auto-Generated on save (or enter code)"
                    className={inputClass}
                  />
                  {errors.dataCode && (
                    <p className="text-[11px] text-rose-500 font-bold mt-1">{(errors.dataCode?.message as string)}</p>
                  )}
                </div>

                {/* 2. Current Status * */}
                <div className="space-y-1.5 text-left">
                  <label className={labelClass}>
                    Current Status <span className="text-red-500">*</span>
                  </label>
                  <select {...register('status')} className={inputClass}>
                    <option value="" className="bg-white text-slate-500">-Select One-</option>
                    {statusOptions.map((st) => (
                      <option key={st} value={st} className="bg-white text-slate-900 font-bold">
                        {st}
                      </option>
                    ))}
                  </select>
                  {errors.status && (
                    <p className="text-[11px] text-rose-500 font-bold mt-1">{(errors.status?.message as string)}</p>
                  )}
                </div>

                {/* 3. Loan Type * */}
                <div className="space-y-1.5 text-left">
                  <label className={labelClass}>
                    Loan Type <span className="text-red-500">*</span>
                  </label>
                  <select {...register('loanType')} className={inputClass}>
                    <option value="" className="bg-white text-slate-500 font-semibold">-Select One-</option>
                    {loanTypeOptions.map((lt) => (
                      <option key={lt} value={lt} className="bg-white text-slate-900 font-bold">
                        {lt}
                      </option>
                    ))}
                  </select>
                  {errors.loanType && (
                    <p className="text-[11px] text-rose-500 font-bold mt-1">{(errors.loanType?.message as string)}</p>
                  )}
                </div>

                {/* 4. Loan Amount * */}
                <div className="space-y-1.5 text-left">
                  <label className={labelClass}>
                    Loan Amount <span className="text-red-500">*</span>
                  </label>
                  <div className="relative flex items-center">
                    <input
                      type="number"
                      step="any"
                      {...register('budget')}
                      placeholder="Enter loan amount amount"
                      className={`${inputClass} pr-9`}
                    />
                    <span className="absolute right-3.5 text-sm font-bold text-slate-400 select-none pointer-events-none">
                      {currencySymbol}
                    </span>
                  </div>
                  {errors.budget && (
                    <p className="text-[11px] text-rose-500 font-bold mt-1">{(errors.budget?.message as string)}</p>
                  )}
                </div>
              </div>

              {/* Row 2: Business Partners *, Lead Category, Case Details, Source */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
                {/* 5. Business Partners * */}
                <div className="space-y-1.5 text-left relative">
                  <label className={labelClass}>
                    Business Partners <span className="text-red-500">*</span>
                  </label>
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setBpDropdownOpen(!bpDropdownOpen)}
                      className={`${inputClass} flex items-center justify-between text-left cursor-pointer`}
                    >
                      <span className={selectedBpList.length === 0 ? "text-slate-400 font-normal" : "text-slate-900 dark:text-white font-semibold truncate pr-4"}>
                        {selectedBpList.length === 0 ? '-Select Business Partners-' : selectedBpList.join(', ')}
                      </span>
                      <Icons.ChevronDown className="w-4 h-4 text-slate-400 flex-shrink-0" />
                    </button>

                    <input type="hidden" {...register('businessPartner')} value={selectedBpVal} />

                    {bpDropdownOpen && (
                      <>
                        <div className="fixed inset-0 z-40" onClick={() => setBpDropdownOpen(false)} />
                        <div className="absolute top-full left-0 w-full mt-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl p-3 z-50 space-y-2 max-h-72 flex flex-col">
                          {/* Search Bar */}
                          <div className="relative">
                            <Icons.Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                            <input
                              type="text"
                              value={bpSearchQuery}
                              onChange={(e) => setBpSearchQuery(e.target.value)}
                              placeholder={`Search out of ${bpOptions.length} banks...`}
                              className="w-full pl-9 pr-8 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-semibold text-slate-800 dark:text-white focus:outline-none focus:ring-2 focus:ring-sky-500"
                              autoFocus
                            />
                            {bpSearchQuery && (
                              <button
                                type="button"
                                onClick={() => setBpSearchQuery('')}
                                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                              >
                                <Icons.X className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>

                          {/* Quick Action Bar */}
                          <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-1.5 px-1 text-[11px] font-bold">
                            <span className="text-slate-400">
                              {bpOptions.filter(b => b.toLowerCase().includes(bpSearchQuery.toLowerCase())).length} Banks Found
                            </span>
                            <div className="flex items-center gap-3">
                              <button
                                type="button"
                                onClick={() => {
                                  const filtered = bpOptions.filter(b => b.toLowerCase().includes(bpSearchQuery.toLowerCase()));
                                  const combined = Array.from(new Set([...selectedBpList, ...filtered]));
                                  setValue('businessPartner', combined.join(', '), { shouldValidate: true });
                                }}
                                className="text-sky-600 dark:text-sky-400 hover:underline cursor-pointer"
                              >
                                Select All
                              </button>
                              <button
                                type="button"
                                onClick={() => setValue('businessPartner', '', { shouldValidate: true })}
                                className="text-rose-500 hover:underline cursor-pointer"
                              >
                                Clear All
                              </button>
                            </div>
                          </div>

                          {/* Scrollable list */}
                          <div className="space-y-1 overflow-y-auto pr-1 flex-1 max-h-48">
                            {bpOptions.filter(b => b.toLowerCase().includes(bpSearchQuery.toLowerCase())).map((opt) => {
                              const isChecked = selectedBpList.includes(opt);
                              return (
                                <button
                                  key={opt}
                                  type="button"
                                  onClick={() => toggleBank(opt)}
                                  className={`w-full flex items-center justify-between px-3 py-2 text-xs font-semibold rounded-xl text-left transition-all ${
                                    isChecked
                                      ? 'bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300 font-bold'
                                      : 'hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300'
                                  }`}
                                >
                                  <div className="flex items-center gap-2.5">
                                    <div className={`w-4 h-4 rounded-md border flex items-center justify-center transition-all ${
                                      isChecked
                                        ? 'bg-[#0284c7] border-[#0284c7] text-white shadow-2xs'
                                        : 'border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800'
                                    }`}>
                                      {isChecked && <Icons.Check className="w-3 h-3 stroke-[3]" />}
                                    </div>
                                    <span>{opt}</span>
                                  </div>
                                  {isChecked && (
                                    <span className="text-[10px] font-bold text-sky-700 bg-sky-100 dark:bg-sky-900/60 dark:text-sky-300 px-1.5 py-0.5 rounded">
                                      Selected
                                    </span>
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                  {errors.businessPartner && (
                    <p className="text-[11px] text-rose-500 font-bold mt-1">{(errors.businessPartner?.message as string)}</p>
                  )}
                </div>

                {/* 6. Lead Category * */}
                <div className="space-y-1.5 text-left">
                  <label className={labelClass}>
                    Lead Category <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    {...register('leadCategory')}
                    placeholder="Lead Category"
                    className={inputClass}
                  />
                  {errors.leadCategory && (
                    <p className="text-[11px] text-rose-500 font-bold mt-1">{(errors.leadCategory?.message as string)}</p>
                  )}
                </div>

                {/* 7. Case Details * */}
                <div className="space-y-1.5 text-left">
                  <label className={labelClass}>
                    Case Details <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    {...register('caseDetails')}
                    placeholder="Case Details"
                    className={inputClass}
                  />
                  {errors.caseDetails && (
                    <p className="text-[11px] text-rose-500 font-bold mt-1">{(errors.caseDetails?.message as string)}</p>
                  )}
                </div>

                {/* 8. Source (Permanently locked to Lead Creator) */}
                <div className="space-y-1.5 text-left">
                  <div className="flex items-center justify-between">
                    <label className={labelClass}>Source</label>
                    <span className="text-[10px] font-bold text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/60 px-2 py-0.5 rounded border border-indigo-200/80 dark:border-indigo-800 flex items-center gap-1">
                      <Icons.Lock className="w-2.5 h-2.5" />
                      Lead Creator
                    </span>
                  </div>
                  <div className="relative flex items-center">
                    <input
                      type="text"
                      {...register('source')}
                      value={id ? (watch('source') || originalCreatorSource || getLoggedInCreatorName() || 'Lead Creator') : (getLoggedInCreatorName() || watch('source') || 'Lead Creator')}
                      readOnly
                      title="Source is permanently fixed to the creator who created this lead and will never change."
                      placeholder="Lead Creator"
                      className={`${inputClass} bg-slate-50/90 dark:bg-slate-800/80 font-bold text-slate-800 dark:text-slate-100 cursor-not-allowed pr-9 select-none`}
                    />
                    <Icons.Lock className="w-4 h-4 text-slate-400 absolute right-3 pointer-events-none" />
                  </div>
                  {errors.source && (
                    <p className="text-[11px] text-rose-500 font-bold mt-1">{(errors.source?.message as string)}</p>
                  )}
                </div>
              </div>

              {/* Row 3: Assign To Team *, Assign To Agent *, PSM *, Follow-up Date * */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
                {/* 9. Assign To Team * */}
                <div className="space-y-1.5 text-left">
                  <label className={labelClass}>
                    Assign To Team <span className="text-red-500">*</span>
                  </label>
                  <select {...register('assignToTeam')} className={inputClass}>
                    <option value="" className="bg-white text-slate-500 font-semibold">-Select One-</option>
                    {allTeams.map((team) => (
                      <option key={team} value={team} className="bg-white text-slate-900 font-bold">
                        {team}
                      </option>
                    ))}
                  </select>
                  {errors.assignToTeam && (
                    <p className="text-[11px] text-rose-500 font-bold mt-1">{(errors.assignToTeam?.message as string)}</p>
                  )}
                </div>

                {/* 10. Assign To Agent * (Multi-Select Checkbox Dropdown) */}
                <div className="space-y-1.5 text-left relative">
                  <label className={labelClass}>
                    Assign To Agent <span className="text-red-500">*</span>
                  </label>
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setAgentDropdownOpen(!agentDropdownOpen)}
                      className={`${inputClass} flex items-center justify-between text-left cursor-pointer`}
                    >
                      <span className={selectedAgentList.length === 0 ? "text-slate-400 font-normal" : "text-slate-900 dark:text-white font-semibold truncate pr-4"}>
                        {selectedAgentList.length === 0 ? '-Select Agent-' : selectedAgentList.join(', ')}
                      </span>
                      <Icons.ChevronDown className="w-4 h-4 text-slate-400 flex-shrink-0" />
                    </button>

                    <input type="hidden" {...register('assignedTo')} value={selectedAgentVal} />

                    {agentDropdownOpen && (
                      <>
                        <div className="fixed inset-0 z-40" onClick={() => setAgentDropdownOpen(false)} />
                        <div className="absolute top-full left-0 w-full min-w-[260px] mt-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl p-3 z-50 space-y-2 max-h-72 flex flex-col">
                          <div className="relative">
                            <Icons.Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                            <input
                              type="text"
                              value={agentSearchQuery}
                              onChange={(e) => setAgentSearchQuery(e.target.value)}
                              placeholder={`Search out of ${filteredUsers.length} agents...`}
                              className="w-full pl-9 pr-8 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-semibold text-slate-800 dark:text-white focus:outline-none focus:ring-2 focus:ring-sky-500"
                              autoFocus
                            />
                            {agentSearchQuery && (
                              <button
                                type="button"
                                onClick={() => setAgentSearchQuery('')}
                                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                              >
                                <Icons.X className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>

                          <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-1.5 px-1 text-[11px] font-bold">
                            <span className="text-slate-400">
                              {filteredUsers.filter(u => u.toLowerCase().includes(agentSearchQuery.toLowerCase())).length} Agents Found
                            </span>
                            <div className="flex items-center gap-3">
                              <button
                                type="button"
                                onClick={() => {
                                  const filtered = filteredUsers.filter(u => u.toLowerCase().includes(agentSearchQuery.toLowerCase()));
                                  const combined = Array.from(new Set([...selectedAgentList, ...filtered]));
                                  setValue('assignedTo', combined.join(', '), { shouldValidate: true });
                                  if (combined.length > 0) clearErrors('assignedTo');
                                }}
                                className="text-sky-600 dark:text-sky-400 hover:underline cursor-pointer"
                              >
                                Select All
                              </button>
                              <button
                                type="button"
                                onClick={() => setValue('assignedTo', '', { shouldValidate: true })}
                                className="text-rose-500 hover:underline cursor-pointer"
                              >
                                Clear All
                              </button>
                            </div>
                          </div>

                          <div className="space-y-1 overflow-y-auto pr-1 flex-1 max-h-48">
                            {filteredUsers.filter(u => u.toLowerCase().includes(agentSearchQuery.toLowerCase())).map((userOpt) => {
                              const isChecked = selectedAgentList.includes(userOpt);
                              return (
                                <button
                                  key={userOpt}
                                  type="button"
                                  onClick={() => toggleAgent(userOpt)}
                                  className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-xs font-semibold transition-all text-left cursor-pointer ${
                                    isChecked
                                      ? 'bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300'
                                      : 'text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                                  }`}
                                >
                                  <div className={`w-4 h-4 rounded flex items-center justify-center border flex-shrink-0 transition-all ${
                                    isChecked ? 'bg-sky-600 border-sky-600 text-white' : 'border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900'
                                  }`}>
                                    {isChecked && <Icons.Check className="w-3 h-3 stroke-[3]" />}
                                  </div>
                                  <span className="truncate">{userOpt}</span>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                  {errors.assignedTo && (
                    <p className="text-[11px] text-rose-500 font-bold mt-1">{(errors.assignedTo?.message as string)}</p>
                  )}
                </div>

                {/* 11. PSM * */}
                <div className="space-y-1.5 text-left">
                  <label className={labelClass}>
                    PSM <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    placeholder="PSM"
                    value={watchedValues.psm || ''}
                    {...register('psm', {
                      onChange: (e) => {
                        if (e.target.value?.trim()) {
                          clearErrors('psm');
                        }
                      }
                    })}
                    className={inputClass}
                  />
                  {psmWarningMessage && (
                    <p className="text-[11px] text-amber-600 font-bold mt-1 leading-normal">{psmWarningMessage}</p>
                  )}
                  {errors.psm && !String(watchedValues.psm || '').trim() && (
                    <p className="text-[11px] text-rose-500 font-bold mt-1">{(errors.psm?.message as string)}</p>
                  )}
                </div>

                {/* 12. Follow-up Date * */}
                <div className="space-y-1.5 text-left">
                  <label className={labelClass}>
                    Follow-up Date <span className="text-red-500">*</span>
                  </label>
                  <div className="relative">
                    <input
                      type="text"
                      value={displayDate}
                      onChange={handleDateChange}
                      placeholder="dd/mm/yyyy"
                      maxLength={10}
                      className={`${inputClass} pr-10`}
                    />
                    <input
                      id="date-picker-leads"
                      type="date"
                      className="sr-only"
                      value={/^\d{4}-\d{2}-\d{2}$/.test(storedDate) ? storedDate : ''}
                      onChange={(e) => {
                        if (e.target.value) setValue('followUpDate', e.target.value, { shouldValidate: true });
                      }}
                      tabIndex={-1}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const el = document.getElementById('date-picker-leads') as HTMLInputElement | null;
                        if (el) { try { el.showPicker(); } catch { el.click(); } }
                      }}
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-400 transition-colors cursor-pointer"
                    >
                      <Icons.Calendar className="w-4 h-4" />
                    </button>
                  </div>
                  {errors.followUpDate && (
                    <p className="text-[11px] text-rose-500 font-bold mt-1">{(errors.followUpDate?.message as string)}</p>
                  )}
                </div>
              </div>

              {/* Row 4: Remarks * (full width) */}
              <div className="space-y-1.5 text-left">
                <label className={labelClass}>
                  Remarks <span className="text-red-500">*</span>
                </label>
                <textarea
                  rows={3}
                  {...register('notes')}
                  placeholder="Remarks"
                  className={textareaClass}
                />
                {errors.notes && (
                  <p className="text-[11px] text-rose-500 font-bold mt-1">{(errors.notes?.message as string)}</p>
                )}
              </div>
            </div>
          </div>

          {/* ================= CARD 2: PERSONAL DETAILS ================= */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-2xl shadow-xs overflow-hidden transition-all">
            {/* Top border bar */}
            <div className="h-1 w-full bg-[#1e293b] dark:bg-slate-700" />

            {/* Header */}
            <div className="px-6 py-4.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 flex items-center justify-center border border-emerald-100/80 dark:border-emerald-900/40 shadow-2xs">
                  <Icons.UserCheck className="w-5 h-5 stroke-[2.2]" />
                </div>
                <div>
                  <h3 className="text-sm font-black text-slate-900 dark:text-white tracking-wider uppercase">
                    PERSONAL DETAILS
                  </h3>
                  <p className="text-xs text-slate-400 font-medium mt-0.5">
                    Customer contact details, location, firm name, and salary attributes
                  </p>
                </div>
              </div>
              <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 bg-slate-100 dark:bg-slate-800 px-3 py-1 rounded-full uppercase tracking-wider">
                11 FIELDS
              </span>
            </div>

            {/* Card 2 Fields: 4 Columns Grid */}
            <div className="p-6 space-y-5">
              {/* Row 1: First Name *, Last Name, Mobile, E-Mail */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
                {/* 1. First Name * */}
                <div className="space-y-1.5 text-left">
                  <label className={labelClass}>
                    First Name <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    {...register('firstName')}
                    placeholder="First Name"
                    className={inputClass}
                  />
                  {errors.firstName && (
                    <p className="text-[11px] text-rose-500 font-bold mt-1">{(errors.firstName?.message as string)}</p>
                  )}
                </div>

                {/* 2. Last Name */}
                <div className="space-y-1.5 text-left">
                  <label className={labelClass}>Last Name</label>
                  <input
                    type="text"
                    {...register('lastName')}
                    placeholder="Last Name"
                    className={inputClass}
                  />
                  {errors.lastName && (
                    <p className="text-[11px] text-rose-500 font-bold mt-1">{(errors.lastName?.message as string)}</p>
                  )}
                </div>

                {/* 3. Mobile */}
                <div className="space-y-1.5 text-left">
                  <label className={labelClass}>Mobile</label>
                  <input
                    type="text"
                    {...register('phone')}
                    placeholder="Mobile"
                    className={inputClass}
                  />
                  {errors.phone && (
                    <p className="text-[11px] text-rose-500 font-bold mt-1">{(errors.phone?.message as string)}</p>
                  )}
                </div>

                {/* 4. E-Mail */}
                <div className="space-y-1.5 text-left">
                  <label className={labelClass}>E-Mail</label>
                  <input
                    type="email"
                    {...register('email')}
                    placeholder="E-Mail"
                    className={inputClass}
                  />
                  {errors.email && (
                    <p className="text-[11px] text-rose-500 font-bold mt-1">{(errors.email?.message as string)}</p>
                  )}
                </div>
              </div>

              {/* Row 2: Company Name, Salary, City, State */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
                {/* 5. Company Name */}
                <div className="space-y-1.5 text-left">
                  <label className={labelClass}>Company Name</label>
                  <input
                    type="text"
                    {...register('company')}
                    placeholder="Company Name"
                    className={inputClass}
                  />
                  {errors.company && (
                    <p className="text-[11px] text-rose-500 font-bold mt-1">{(errors.company?.message as string)}</p>
                  )}
                </div>

                {/* 6. Salary */}
                <div className="space-y-1.5 text-left">
                  <label className={labelClass}>Salary</label>
                  <div className="relative flex items-center">
                    <input
                      type="number"
                      step="any"
                      {...register('salary')}
                      placeholder="Enter salary amount"
                      className={`${inputClass} pr-9`}
                    />
                    <span className="absolute right-3.5 text-sm font-bold text-slate-400 select-none pointer-events-none">
                      {currencySymbol}
                    </span>
                  </div>
                  {errors.salary && (
                    <p className="text-[11px] text-rose-500 font-bold mt-1">{(errors.salary?.message as string)}</p>
                  )}
                </div>

                {/* 7. City */}
                <div className="space-y-1.5 text-left">
                  <label className={labelClass}>City</label>
                  <input
                    type="text"
                    {...register('city')}
                    placeholder="City"
                    className={inputClass}
                  />
                  {errors.city && (
                    <p className="text-[11px] text-rose-500 font-bold mt-1">{(errors.city?.message as string)}</p>
                  )}
                </div>

                {/* 8. State */}
                <div className="space-y-1.5 text-left">
                  <label className={labelClass}>State</label>
                  <select {...register('state')} className={inputClass}>
                    <option value="" className="bg-white text-slate-500 font-semibold">-Select One-</option>
                    {INDIAN_STATES.map((st) => (
                      <option key={st} value={st} className="bg-white text-slate-900 font-bold">
                        {st}
                      </option>
                    ))}
                  </select>
                  {errors.state && (
                    <p className="text-[11px] text-rose-500 font-bold mt-1">{(errors.state?.message as string)}</p>
                  )}
                </div>
              </div>

              {/* Row 3: PinCode, Country, Present Address (spans 2 cols) */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
                {/* 9. PinCode */}
                <div className="space-y-1.5 text-left">
                  <label className={labelClass}>PinCode</label>
                  <input
                    type="text"
                    {...register('pinCode')}
                    placeholder="PinCode"
                    className={inputClass}
                  />
                  {errors.pinCode && (
                    <p className="text-[11px] text-rose-500 font-bold mt-1">{(errors.pinCode?.message as string)}</p>
                  )}
                </div>

                {/* 10. Country */}
                <div className="space-y-1.5 text-left">
                  <label className={labelClass}>Country</label>
                  <select {...register('country')} className={inputClass}>
                    {['INDIA', 'UNITED STATES', 'UNITED KINGDOM', 'UAE', 'SINGAPORE', 'CANADA', 'AUSTRALIA'].map((c) => (
                      <option key={c} value={c} className="bg-white text-slate-900 font-bold">
                        {c}
                      </option>
                    ))}
                  </select>
                  {errors.country && (
                    <p className="text-[11px] text-rose-500 font-bold mt-1">{(errors.country?.message as string)}</p>
                  )}
                </div>

                {/* 11. Present Address (spans 2 columns) */}
                <div className="space-y-1.5 text-left col-span-1 sm:col-span-2 lg:col-span-2">
                  <label className={labelClass}>Present Address</label>
                  <textarea
                    rows={1}
                    {...register('presentAddress')}
                    placeholder="Present Address"
                    className={textareaClass}
                  />
                  {errors.presentAddress && (
                    <p className="text-[11px] text-rose-500 font-bold mt-1">{(errors.presentAddress?.message as string)}</p>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Bottom Footer Actions Bar */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row items-center justify-between gap-4 shadow-xs">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-500 dark:text-slate-400">
              <Icons.Info className="w-4 h-4 text-indigo-500 flex-shrink-0" />
              <span>
                Fields marked with <span className="text-red-500 font-bold">*</span> are required
              </span>
            </div>

            <div className="flex items-center gap-3 w-full sm:w-auto justify-end">
              <button
                type="button"
                onClick={handleCancelForm}
                className="h-10 px-4 bg-[#fff1f2] hover:bg-[#ffe4e6] text-[#e11d48] border border-[#fecdd3] rounded-xl text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <Icons.X className="w-3.5 h-3.5 stroke-[2.5]" />
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="h-10 px-6 bg-[#0284c7] hover:bg-[#0369a1] text-white rounded-xl text-xs font-bold shadow-md shadow-sky-500/20 flex items-center gap-2 transition-all cursor-pointer disabled:opacity-50"
              >
                {saving ? (
                  <Icons.Loader className="w-4 h-4 animate-spin" />
                ) : (
                  <Icons.CheckCircle2 className="w-4 h-4 stroke-[2.5]" />
                )}
                Save & Create Lead
              </button>
            </div>
          </div>
        </form>

        {/* Attachments & Audit below card (only in Edit mode) */}
        {id && renderAuditAndAttachments()}
      </div>
    );
  };
  if (!activeModule || loading) {
    return (
      <div className="space-y-6 max-w-7xl mx-auto">
        <div className="h-8 w-64 rounded-xl bg-slate-200 dark:bg-slate-800 animate-pulse"></div>
        <div className="h-96 rounded-3xl bg-slate-100 dark:bg-slate-850 animate-pulse"></div>
      </div>
    );
  }

  // Use specialized layout for Leads module
  if (apiPath === 'leads') {
    return renderLeadsForm();
  }

  const sections = groupFields(activeModule.fields);

  return (
    <div className="space-y-6 max-w-5xl mx-auto text-left">
      
      {/* breadcrumbs */}
      <div className="flex items-center gap-2 text-[11px] font-bold text-[#374151] dark:text-slate-400 uppercase tracking-wider">
        <Link to={`/modules/${activeModule.apiPath}`} className="hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors">
          {activeModule.pluralLabel}
        </Link>
        <Icons.ChevronRight className="w-3.5 h-3.5 text-slate-500" />
        <span className="text-[#111827] dark:text-white font-bold">
          {id ? `Edit: ${recordName}` : `New ${activeModule.singularLabel}`}
        </span>
      </div>

      {/* Main card box */}
      <div className="card-premium p-0 overflow-hidden relative">
        
        {/* Header */}
        <div className="px-4 sm:px-6 md:px-8 py-4 sm:py-5 border-b border-[#EAE4DA] dark:border-slate-800 bg-[#F8F5F1]/60 dark:bg-slate-850 flex justify-between items-center">
          <h2 className="text-xs sm:text-sm font-bold text-[#111827] dark:text-white uppercase tracking-wider">
            {id ? `Edit ${activeModule.singularLabel}: ${recordName}` : `Create ${activeModule.singularLabel}`}
          </h2>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit(onSubmitForm)} autoComplete="off">
          
          {sections.map((section) => (
            <div key={section.title} className="p-4 sm:p-6 md:p-8 border-b border-[#EAE4DA] dark:border-slate-800 last:border-b-0 space-y-5 sm:space-y-6">
              <div className="flex items-center gap-2.5 pb-1.5 mb-2">
                <div className="w-1.5 h-3.5 bg-[#17223B] dark:bg-indigo-500 rounded-full" />
                <h3 className="text-xs font-bold text-[#111827] dark:text-white uppercase tracking-wider">
                  {section.title}
                </h3>
              </div>
              
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-x-4 sm:gap-x-6 gap-y-4 sm:gap-y-5">
                {section.fields.map((field) => renderField(field))}
              </div>
            </div>
          ))}

          {/* Centered actions footer */}
          <div className="p-4 sm:p-6 bg-[#F8F5F1]/60 dark:bg-slate-850 border-t border-[#EAE4DA] dark:border-slate-800 flex items-center justify-center gap-3 sm:gap-4">
            <button
              type="button"
              onClick={handleCancelForm}
              className="btn-secondary-premium h-10 px-5 text-xs font-bold cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="btn-primary-premium h-10 px-6 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            >
              {saving && <Icons.Loader className="w-3.5 h-3.5 animate-spin" />}
              Save
            </button>
          </div>

        </form>

      </div>

      {/* Attachments & Audit below card (only in Edit mode) */}
      {id && renderAuditAndAttachments()}
    </div>
  );
}
