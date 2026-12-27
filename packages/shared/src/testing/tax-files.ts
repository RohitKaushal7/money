/** Test-only: AIS and ITR files in the shape the tax department writes them, with made-up people and payers. */

export const PAN = "ABCPK1234L";

type Row = [
	date: string,
	paid: string | null,
	deducted: string | null,
	status?: string,
];

/** One payer's element in the list of tax deducted. */
export function tds(
	code: string,
	section: string,
	payer: string,
	tan: string,
	rows: Row[],
	title = "Interest",
) {
	return {
		title,
		infoSrcId: tan,
		l1Src: "AIS_TDS_TCS",
		l2: {
			columnLabel: [],
			columnData: [
				[
					title,
					section,
					title,
					`${payer} (${tan})`,
					String(rows.length),
					"0",
					code,
					null,
					"",
				],
			],
		},
		l1: {
			columnLabel: [
				"tsnId",
				"quarter",
				"transactionDate",
				"amtPaid",
				"amountDeducted",
				"amountDeposited",
				"status",
				"transFeedback",
			].map((field) => ({ field, name: field })),
			// real rows carry more cells than there are labels
			columnData: rows.map(([date, paid, cut, status = "Active"], i) => [
				`9000${i}`,
				"Q1(Apr-Jun)",
				date,
				paid,
				cut,
				cut,
				status,
				"Optional",
				null,
				tan,
				"",
				null,
			]),
		},
	};
}

/** One payer's element in the list of what was reported without tax. */
export function reported(
	code: string,
	section: string,
	payer: string,
	amounts: [amount: string, status?: string][],
	title = "Interest from deposit",
) {
	const id = `${"AAACA0000A"}.AB1`;
	return {
		title,
		infoSrcId: id,
		l1Src: "AIS_SFT_ACNT",
		l2: {
			columnLabel: [],
			columnData: [
				[title, section, title, `${payer} (${id})`, "1", "0", code, null, ""],
			],
		},
		l1: {
			columnLabel: [
				"tsnId",
				"reportedOn",
				"accountNo",
				"accountType",
				"amtPaid",
				"status",
				"transFeedback",
			].map((field) => ({ field, name: field })),
			columnData: amounts.map(([amount, status = "Active"], i) => [
				`8000${i}`,
				"27/05/2026",
				"XX1234",
				"Time Deposit",
				amount,
				status,
				"Optional",
				null,
			]),
		},
	};
}

export function taxPaid(rows: [fy: string, total: string, date: string][]) {
	return {
		title: "",
		columnLabel: [
			"Financial Year",
			"Major Head",
			"Minor Head",
			"Tax (A)",
			"Surcharge (B)",
			"Education Cess (C)",
			"Others (D)",
			"Total (A+B+C+D)",
			"BSR Code",
			"Date Of Deposit",
			"Challan Serial Number",
			"Challan Identification Number",
		],
		columnData: rows.map(([fy, total, date]) => [
			fy,
			"Income Tax (Other than Companies)",
			"Advance Tax",
			total,
			"0",
			"0",
			"0",
			total,
			"0000000",
			date,
			"1",
			"1",
		]),
	};
}

export function ais(o: {
	year?: string;
	label?: string;
	pan?: string;
	tds?: unknown[];
	sft?: unknown[];
	paid?: unknown[];
}) {
	return {
		metadata: {
			loggedInPan: o.pan ?? PAN,
			downloadDate: "27-Dec-2026",
			jsonVersion: "15.0.0",
		},
		header: {
			title: "AIS",
			columnLabel: [o.label ?? "Tax Year (T.Y.)"],
			columnData: [o.year ?? "2026-27"],
		},
		partA: {
			heading: "A",
			columnLabel: ["PAN", "Address"],
			columnData: [o.pan ?? PAN, "1 Test Road"],
		},
		partB: {
			title: "B",
			sections: [
				{ sectionKey: "tdsTcs", title: "B1", elements: o.tds ?? [] },
				{ sectionKey: "sft", title: "B2", elements: o.sft ?? [] },
				{
					sectionKey: "paymentOfTaxes",
					title: "B3",
					elements: o.paid ?? [{ title: "" }],
				},
				{
					sectionKey: "demandAndRefund",
					title: "B4",
					subSections: [{ title: "refund", elements: [{}] }],
				},
				{
					sectionKey: "other-info",
					title: "B7",
					elements: [{ title: "", l2: { columnLabel: [], columnData: [] } }],
				},
			],
		},
		footer: {},
	};
}

export function itr(
	o: {
		pan?: string;
		year?: string;
		balance?: number;
		refund?: number;
		salaryTds?: number;
		tds?: [tan: string, amount: number, tds: number][];
	} = {},
) {
	const others = o.tds ?? [["ABCD01234E", 10000, 1000]];
	return {
		ITR: {
			ITR2: {
				CreationInfo: { JSONCreationDate: "2026-07-19" },
				Form_ITR2: { FormName: "ITR-2", AssessmentYear: o.year ?? "2026" },
				PartA_GEN1: {
					PersonalInfo: {
						PAN: o.pan ?? PAN,
						DOB: "1980-01-01",
						Address: { ResidenceNo: "1 Test Road", MobileNo: 9000000000 },
					},
					FilingStatus: { OptOutNewTaxRegime: "N" },
				},
				ScheduleS: { TotalGrossSalary: 1500000 },
				ScheduleOS: {
					IncOthThanOwnRaceHorse: { InterestGross: 90000, DividendGross: 4000 },
				},
				"PartB-TI": { TotalIncome: 1519000 },
				PartB_TTI: {
					ComputationOfTaxLiability: {
						NetTaxLiability: 110000,
						IntrstPay: { TotalIntrstPay: 500 },
					},
					TaxPaid: {
						TaxesPaid: {
							AdvanceTax: 2000,
							SelfAssessmentTax: 0,
							TCS: 0,
							TDS: 101000,
							TotalTaxesPaid: 103000,
						},
						BalTaxPayable: o.balance ?? 7500,
					},
					Refund: {
						RefundDue: o.refund ?? 0,
						BankAccountDtls: {
							AddtnlBankDetails: [{ BankAccountNo: "123456789" }],
						},
					},
				},
				ScheduleTDS1: {
					TDSonSalary: [
						{
							EmployerOrDeductorOrCollectDetl: {
								TAN: "EMPL01234A",
								EmployerOrDeductorOrCollecterName: "TEST EMPLOYER",
							},
							IncChrgSal: 1500000,
							TotalTDSSal: o.salaryTds ?? 100000,
						},
					],
				},
				ScheduleTDS2: {
					TDSOthThanSalaryDtls: others.map(
						([TANOfDeductor, GrossAmount, cut]) => ({
							TANOfDeductor,
							GrossAmount,
							HeadOfIncome: "OS",
							TaxDeductCreditDtls: {
								TaxDeductedOwnHands: cut,
								TaxClaimedOwnHands: cut,
							},
						}),
					),
				},
			},
		},
	};
}
