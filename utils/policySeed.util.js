import { PolicyDocument } from "../model/policyDocument.model.js";

/**
 * Client ke diye hue EXACT legal texts (29 Dec 2026), Version 1.0.
 * Wording bilkul nahi badli gayi — sirf ek bare document ko alag alag
 * documents mein baanta gaya hai:
 *   Customer: Part A §1-13, Part B §14-20, Part C §21-35, Part D §36-43,
 *             Part E acceptance wording Customer Agreement ke footer mein.
 *   Provider: Part A §1-17, Part B §18-31, Part C §32-39,
 *             Part D acceptance wording Provider Agreement ke footer mein,
 *             Safety & Conduct Guidelines (18 rules, poora text).
 * Provider document ke aakhir mein "DEVELOPER IMPLEMENTATION
 * INSTRUCTIONS" legal text nahi tha — wo seed mein shamil nahi.
 * Effective Date client document mein "[Date of publication]" hai;
 * jab tak client asal tareekh confirm nahi karta wahi rehta hai.
 * Privacy email placeholder "[OWVO privacy email address]" bhi text
 * ke andar waisa hi hai (client se confirm hona baaqi hai).
 *
 * Seed idempotent hai: $setOnInsert — jo document pehle se maujood hai
 * (admin ne edit/publish/archive kiya ho) wo kabhi overwrite nahi hota.
 */

const EFFECTIVE_DATE_PLACEHOLDER = "[Date of publication]";
const SEED_VERSION = "1.0";

const CUSTOMER_HEADER = `OWVO Customer Agreement & Privacy Policies

Company: OWVO LTD
Company Registration Number: 16988085
Registered in: England and Wales
Registered Office: Unit 52, Stratford Workshops, Burford Road, London, E15 2SP, United Kingdom
Website: www.owvoapp.com
Effective Date: [Date of publication]
Version: 1.0`;

const PROVIDER_HEADER = `OWVO PROVIDER AGREEMENT & PRIVACY POLICIES

Company: OWVO LTD
Company Registration Number: 16988085
Registered in: England and Wales
Registered Office: Unit 52, Stratford Workshops, Burford Road, London, E15 2SP, United Kingdom
Website: www.owvoapp.com
Effective Date: [Date of publication]
Version: 1.0`;

// Safety Guidelines ke source text mein company header / version /
// effective date nahi tha — baaqi documents jaisa header upar joda gaya
// hai taake har document apne aap mein mukammal ho; 18 rules ka text
// bilkul waisa hi hai jaisa client ne bheja.
const SAFETY_HEADER = `OWVO Safety & Conduct Guidelines

Company: OWVO LTD
Company Registration Number: 16988085
Registered in: England and Wales
Registered Office: Unit 52, Stratford Workshops, Burford Road, London, E15 2SP, United Kingdom
Website: www.owvoapp.com
Effective Date: [Date of publication]
Version: 1.0`;

const CUSTOMER_AGREEMENT_BODY = `${CUSTOMER_HEADER}

⸻

PART A — CUSTOMER AGREEMENT

1. Introduction

This Agreement governs the use of the OWVO Customer application, website and associated services operated by OWVO LTD.

OWVO operates a platform connecting customers with vehicle washing, cleaning and detailing providers, including driveway providers and traditional car wash businesses.

OWVO facilitates bookings, payments, communications and customer support. The identity of the trader responsible for supplying the service and the applicable contractual arrangements will be disclosed before the customer becomes bound by a booking contract.

2. Customer Eligibility and Registration

Customers must:

* Be at least 18 years of age.
* Provide accurate personal and contact information.
* Maintain accurate vehicle information.
* Keep their account credentials secure.
* Update their personal information when necessary.
* Use the platform for lawful purposes.

Customers must not create fraudulent accounts, impersonate another person or misuse the platform.

3. Booking a Car Wash

Customers may book available services through the OWVO application by:

* Entering a postcode or location.
* Selecting a driveway provider or traditional car wash service.
* Selecting their vehicle and preferred wash package.
* Choosing optional additional services.
* Confirming the displayed price and payment method.

Customers may request an immediate wash through Wash Now or schedule a future appointment through Book for Later.

Bookings are subject to provider availability, supported locations and operating hours.

4. Service Location and Arrival

Customers are responsible for travelling to the confirmed provider’s service location.

Customers must follow the booking directions, arrive at the agreed time and respect the provider’s property, neighbouring properties and surrounding community.

If a customer is running late, they should notify the provider through the application.

5. Pricing and Payments

The total applicable price, including mandatory charges and applicable taxes, will be displayed before the customer confirms the booking.

All OWVO booking payments must be made through the application’s supported payment methods.

For immediate bookings, the payment may initially be authorised and captured once the booking is confirmed and accepted by a provider.

If no provider accepts the booking, the payment authorisation will be released.

Customers must not arrange unauthorised payments outside the OWVO platform.

Customer tips are entirely voluntary.

6. Customer Conduct

Customers must treat providers, their employees, neighbours and members of the public with respect.

The following behaviour is prohibited:

* Harassment or discrimination.
* Abusive, threatening or aggressive behaviour.
* Inappropriate personal comments.
* Deliberate damage to property or equipment.
* Fraudulent payment activity.
* Misuse of provider contact information.
* Behaviour that compromises another person’s safety or privacy.

7. Vehicle Safety and Personal Belongings

Customers must provide accurate information about their vehicle and disclose any known condition that may affect the safe delivery of the selected service.

Customers should remove valuable belongings from their vehicles before cleaning begins.

Customers should report suspected damage or missing belongings to OWVO Support as soon as reasonably possible.

Nothing in this Agreement excludes liability where the law provides a right to compensation or another remedy.

8. Service Quality

Vehicle washing and cleaning services must be delivered with reasonable care and skill and in accordance with the selected service package.

Customers may raise concerns about incomplete, unsatisfactory or incorrectly delivered services through OWVO Support.

Where applicable, customers may be entitled to repeat performance, an appropriate price reduction, a refund or other statutory remedies.

9. Ratings and Reviews

Customers may submit ratings and reviews following completed services.

Reviews must reflect genuine experiences and must not contain abusive, discriminatory, fraudulent or unlawful material.

OWVO may moderate reviews that breach its published standards.

10. Account Security

Customers are responsible for protecting their passwords and account access.

Suspected unauthorised access, fraudulent transactions or security concerns should be reported immediately through OWVO Support.

OWVO may request additional verification where necessary to protect customers and prevent fraud.

11. Account Suspension and Termination

OWVO may restrict, suspend or terminate accounts for serious misconduct, fraudulent activity, safety concerns or repeated breaches of this Agreement.

Customers may contact OWVO Support to request a review of an account decision.

Account closure does not remove existing statutory rights or outstanding lawful obligations.

12. Liability and Consumer Rights

Nothing in this Agreement excludes or restricts liability for death or personal injury caused by negligence, fraud, fraudulent misrepresentation or any liability that cannot lawfully be excluded.

Customers retain all applicable statutory rights, including those under the Consumer Rights Act 2015.

13. Governing Law and Changes

This Agreement is governed by the laws of England and Wales, subject to applicable mandatory consumer protections.

OWVO may update this Agreement where necessary and will communicate material changes to customers.

Changes will not retrospectively remove rights arising from existing bookings.

⸻

PART E — ACCEPTANCE

44. Customer Agreement Acceptance

By accepting this Agreement, I confirm that I have read and understood the OWVO Customer Agreement and Cancellation & Refund Policy and agree to the applicable terms.

I acknowledge that OWVO has made its Customer Privacy Policy and Cookie Policy available to me.

Registration checkbox

☐ I have read and accept the OWVO Customer Agreement and Cancellation & Refund Policy.

Continue

Where a service is requested within the statutory cancellation period, a separate confirmation must be presented at booking.

☐ I expressly request that the service begins before the end of the 14-day cancellation period. I understand that my statutory right to cancel will end when the service has been fully performed, and that a proportionate charge may apply if I cancel after performance begins.`;

const CANCELLATION_REFUND_BODY = `${CUSTOMER_HEADER}

⸻

PART B — CANCELLATION & REFUND POLICY

14. Customer Cancellations

Customers may cancel bookings through the OWVO application or by contacting OWVO Support.

The cancellation reason may be requested to help OWVO improve its services. Providing a reason is optional when exercising a statutory cancellation right.

15. Statutory Cancellation Rights

Where the statutory cancellation period applies to a service contract, customers have 14 days from the date the contract is entered into to cancel.

If a customer wishes the service to begin during this period, OWVO will request their express agreement.

Where a customer expressly requests early performance and then cancels after the service has begun, a proportionate charge may apply where legally permitted.

The statutory right to cancel may end once the service has been fully performed following the customer’s express request and acknowledgement of that consequence.

16. Provider Cancellations

If a provider cancels before delivering the service, the customer will receive a full refund of any captured booking payment or a release of the payment authorisation.

Customers may then request another available provider.

17. No Provider Available

If OWVO cannot find an available provider, any applicable payment authorisation will be released.

The customer’s bank may require additional time to remove a pending authorisation from their account.

18. Missed Appointments

Customers should arrive at the agreed time and notify the provider if they are delayed.

Any applicable missed appointment or cancellation charges must be fair, lawful and clearly disclosed before booking.

Statutory cancellation and refund rights remain applicable.

19. Refunds

Refunds may apply where:

* A provider cancels the booking.
* A paid service is not delivered.
* An incorrect or duplicate payment is made.
* A customer is entitled to a refund under applicable consumer law.
* A service complaint is resolved with an appropriate refund.

Refunds will normally be returned to the original payment method, unless the customer expressly agrees otherwise.

Statutory refunds will be issued within the applicable legal time limits.

20. Cancellation Form

Customers may use the following form to exercise their applicable cancellation rights:

To OWVO LTD, Unit 52, Stratford Workshops, Burford Road, London, E15 2SP, United Kingdom.

I hereby give notice that I cancel my contract for the following service:

* Service and booking reference:
* Date of booking:
* Customer name:
* Customer address:
* Date:
* Signature, if submitted on paper:

Use of this form is optional.`;

const CUSTOMER_PRIVACY_BODY = `${CUSTOMER_HEADER}

⸻

PART C — CUSTOMER PRIVACY POLICY

21. Introduction

OWVO LTD is responsible for the personal information it processes as a data controller in connection with the OWVO customer platform.

OWVO processes personal information in accordance with applicable UK data protection legislation, including the UK GDPR and Data Protection Act 2018, as amended.

22. Information We Collect

Depending on the services and features used, we collect information including:

Personal information

* Full name.
* Email address.
* Telephone number.
* Account and verification information.

Vehicle information

* Vehicle registration number.
* Vehicle make and model.
* Vehicle size and other relevant booking information.

Location information

* Postcodes and selected addresses.
* Device location when permission has been granted.
* Location information required for provider matching and navigation.

Booking and payment information

* Booking history.
* Payment references and transaction status.
* Refunds, promotions and tips.

Communications

* Customer support tickets.
* Messages exchanged through the platform.
* Reviews, complaints and documents voluntarily submitted.

Technical information

* Device information.
* IP address.
* Application usage and diagnostic information.
* Security and session information.

Information may be obtained directly from customers, their devices, service providers, payment processors and authorised vehicle information services.

23. How We Use Personal Information

OWVO uses personal information to:

* Create and manage customer accounts.
* Process bookings and payments.
* Match customers with available providers.
* Provide maps and navigation.
* Send booking confirmations and service notifications.
* Resolve complaints and payment disputes.
* Prevent fraud and maintain platform security.
* Improve the application and its services.
* Comply with applicable legal obligations.

24. Lawful Bases for Processing

Depending on the purpose, OWVO relies on:

* Contract: To provide account, booking, payment and customer support services.
* Legal obligation: To comply with applicable financial, tax and legal requirements.
* Legitimate interests: To protect platform security, prevent fraud, investigate complaints and improve services, subject to appropriate consideration of customers’ rights.
* Consent: For optional marketing, tracking technologies and other activities where consent is required.

Customers may withdraw their consent at any time where processing relies on consent.

25. Location Permissions

OWVO uses location information to identify nearby providers, process location-based bookings and support navigation.

Customers may manage location permissions through their device settings.

Disabling location access may limit certain features. Customers may enter a postcode or address manually where this functionality is available.

26. Payment Information

Payments are processed through supported payment providers, including Stripe.

OWVO uses transaction references, payment status and limited payment-method information to administer bookings, payments and refunds.

Full payment card details are handled through the relevant payment provider’s secure payment systems.

27. Information Sharing

Where necessary, personal information may be shared with:

* Providers fulfilling customer bookings.
* Stripe and other authorised payment processors.
* Mapping and navigation service providers.
* Hosting, communication and technical service providers.
* Professional advisers and insurers.
* Regulatory authorities and law enforcement where legally justified.

Providers receive information necessary to fulfil the relevant booking.

Third-party processing is subject to applicable data protection requirements.

28. International Data Transfers

Where personal information is transferred outside the United Kingdom, OWVO will use applicable lawful transfer mechanisms and appropriate safeguards.

Customers may contact OWVO to obtain further information regarding relevant transfers and safeguards.

29. Data Security

OWVO uses appropriate technical and organisational measures to protect personal information against unauthorised access, misuse, disclosure and loss.

Access to customer information is restricted according to legitimate operational requirements.

30. Data Retention

OWVO retains personal information for only as long as necessary for the purposes described in this policy.

Retention periods are determined by account activity, booking history, applicable financial record requirements, legal obligations, dispute resolution and security requirements.

Specific retention periods for account information, financial records, location information, support communications and technical logs will be set out in OWVO’s published retention schedule.

31. Customer Data Protection Rights

Subject to applicable legal conditions, customers may have the right to:

* Access their personal information.
* Correct inaccurate information.
* Request deletion of personal information.
* Restrict processing.
* Object to certain processing.
* Request data portability.
* Withdraw consent.
* Challenge relevant automated decisions and request human review where applicable.

Requests may be submitted through OWVO Support or the published privacy contact.

32. Account Deletion

Customers may request account deletion through the application or OWVO Support.

OWVO will delete or anonymise information where appropriate.

Certain information may be retained where required for legal, financial, fraud prevention or dispute resolution purposes.

33. Marketing Preferences

Customers may manage promotional email, SMS and notification preferences through available account settings or unsubscribe options.

Essential booking, payment, account and security communications may continue where necessary.

34. Children’s Privacy

OWVO customer accounts are intended for individuals aged 18 or over.

OWVO will take appropriate action where it becomes aware that personal information has been collected unlawfully from a child.

35. Privacy Complaints

Customers may contact OWVO regarding concerns about the handling of their personal information.

Privacy contact: [OWVO privacy email address]

Customers also have the right to complain to the Information Commissioner’s Office (ICO).

Website: www.ico.org.uk`;

const CUSTOMER_COOKIE_BODY = `${CUSTOMER_HEADER}

⸻

PART D — COOKIE POLICY

36. Introduction

This Cookie Policy explains how OWVO uses cookies and similar storage and access technologies within its website and customer application.

These technologies may include browser cookies, application storage, software development kits (SDKs), device identifiers and tracking pixels.

37. Essential Technologies

Essential technologies support the operation and security of the OWVO platform.

These may be used for:

* Account authentication.
* Session management.
* Booking functionality.
* Payment security.
* Fraud prevention.
* Remembering privacy preferences.

Where these technologies are strictly necessary to provide the requested service, they may operate without optional tracking consent.

38. Analytics Technologies

Where enabled, analytics technologies help OWVO understand application performance, identify errors and improve the customer experience.

OWVO will request consent for optional analytics technologies.

39. Functional Technologies

Where used, functional technologies may remember customer preferences and personalise certain application features.

Optional functional technologies will be subject to customer preferences and applicable consent requirements.

40. Advertising and Marketing Technologies

Where implemented, advertising technologies may be used to measure marketing campaigns and deliver relevant promotional content.

Optional advertising and marketing tracking will remain disabled until the customer provides the required consent.

41. Third-Party Technologies

Certain OWVO features may rely on third-party services, including Stripe, Google Maps and authorised analytics or communication services.

The published cookie register will identify the technologies actually used, their providers, purposes, durations and whether any third party can access the stored information.

42. Managing Cookie Preferences

Customers may manage optional tracking through:

Account → Legal & Policies → Cookie Preferences.

Customers will be provided with the following options:

* Accept all.
* Reject optional cookies.
* Manage preferences.

Optional tracking preferences may be changed or withdrawn at any time.

Customers who reject optional tracking will still be able to access OWVO’s essential booking services.

43. Cookie Policy Updates

OWVO may update this Cookie Policy when its technologies, services or applicable legal requirements change.

Customers will be asked to renew their consent where necessary.`;

const PROVIDER_AGREEMENT_BODY = `${PROVIDER_HEADER}

⸻

PART A — PROVIDER AGREEMENT

1. Introduction

This Agreement governs the relationship between OWVO LTD and providers offering vehicle washing, cleaning and detailing services through the OWVO platform, including driveway providers and traditional car wash businesses.

By accepting this Agreement, providers agree to comply with OWVO’s operational requirements, professional standards and applicable laws.

2. Provider Eligibility and Verification

All providers must:

* Be at least 18 years of age.
* Provide accurate personal or business information.
* Complete the required identity and account verification.
* Provide valid insurance and supporting documentation.
* Provide evidence of eligibility to carry out their business activities where required.
* Complete the required OWVO Academy training.
* Maintain accurate personal, business and banking information.

Providing false or misleading information may result in account suspension or removal.

3. Professional Conduct

Providers must treat customers, neighbours and members of the public professionally and respectfully.

The following behaviour is prohibited:

* Harassment, discrimination or inappropriate personal comments.
* Aggressive behaviour, arguments or threatening language.
* Smoking while delivering customer services.
* Working under the influence of alcohol or drugs.
* Loud music, excessive noise or disruptive behaviour.
* Behaviour that compromises customer safety or privacy.

4. Platform Pricing and Commission

Service prices are displayed through the OWVO platform.

OWVO charges a commission of 25% on service bookings. The remaining 75% is allocated to the provider, subject to applicable taxes, disclosed fees and lawful adjustments.

Providers must not negotiate unauthorised prices, request additional charges, accept cash for OWVO bookings or encourage customers to pay outside the platform.

5. Payments, Earnings and Tips

All OWVO bookings must be paid through the application.

Provider earnings and payouts are processed through OWVO’s payment system and Stripe, subject to account verification, completed services, applicable processing times and legitimate refund or dispute adjustments.

Providers can access their earnings history, completed washes and payout information through the Earnings & Payouts section.

Customer tips are voluntary. Providers must not pressure customers to provide tips.

6. Bank Account Security and Verification

Providers must maintain accurate and verified bank account details.

When adding a new bank account, providers must complete the required security verification, provide valid account information and upload a recent bank statement.

When changing an existing bank account, providers must:

* Confirm the last four digits of their existing account number.
* Complete verification using a one-time security code sent to their previously verified phone number or email address.
* Provide their new bank account details.
* Upload a recent bank statement confirming account ownership.
* Submit the new information for verification and admin approval.

The new account will remain pending until the required verification and approval have been completed.

Bank account details will be displayed in masked format for security.

Providers will be notified when their bank details are approved or rejected.

Providers must report suspected unauthorised changes immediately and must keep their security codes confidential.

7. Booking Acceptance and Cancellation

Providers may accept or decline incoming booking requests.

Once a booking has been accepted, providers must make reasonable efforts to complete the service professionally and on time.

If a provider needs to cancel an accepted booking:

* A cancellation reason must be selected through the application.
* The booking must be cancelled promptly.
* The customer must be notified.
* Providers must not deliberately encourage customers to cancel on their behalf.

Legitimate reasons may include emergencies, illness, equipment failure, severe weather or unsafe working conditions.

Repeated unjustified cancellations may result in an account review, warning, temporary suspension or permanent removal.

If a provider cancels before delivering the service, the customer’s payment authorisation will be released or their payment refunded, as applicable.

8. Account Security and Job Responsibility

Providers must keep their account credentials secure.

Individual providers must personally complete accepted bookings. Approved traditional car wash businesses may use authorised staff in accordance with OWVO’s verification requirements.

Unauthorised account sharing, impersonation, job swapping and fraudulent activities are prohibited.

9. Approved Service Locations

Providers must operate from an OWVO-approved driveway or registered car wash location.

Providers are responsible for obtaining applicable property permissions, planning approvals, environmental permissions and insurance.

Service locations must be safe, accessible and suitable for vehicle washing.

10. Residential and Community Standards

Providers operating within residential areas must:

* Keep noise levels low.
* Avoid blocking roads, pavements or neighbouring driveways.
* Respect neighbours and local communities.
* Use equipment responsibly.
* Follow applicable local regulations.

11. Availability and Operating Hours

Providers may choose their availability within OWVO’s permitted operating arrangements.

OWVO may apply operating hours, daily booking limits and geographical restrictions to support safe and reliable service delivery.

Providers must keep their availability accurate and avoid accepting bookings they cannot reasonably complete.

12. Health, Safety and Environmental Responsibilities

Providers must:

* Maintain a clean and safe working environment.
* Use suitable equipment and cleaning products.
* Follow applicable health and safety requirements.
* Dispose of wastewater and chemicals lawfully.
* Prevent contaminated water from entering surface water drains.
* Comply with applicable water-use restrictions.
* Report accidents, injuries and unsafe conditions promptly.

13. Service Quality and Vehicle Protection

Providers must complete services according to the customer’s selected OWVO package and exercise reasonable care and skill.

Providers must protect customer vehicles and belongings, document pre-existing damage where appropriate and report any damage caused during the service.

Customer vehicles must only be moved with appropriate permission.

Providers must accurately update booking statuses and only mark a wash as completed after the agreed service has been delivered.

14. Insurance, Tax and Legal Responsibilities

Providers must maintain appropriate insurance covering their business activities, customer vehicles and applicable liability risks.

Providers are responsible for their applicable tax obligations, business expenses and legal responsibilities.

Traditional car wash businesses employing staff must comply with applicable employment, insurance and workplace safety requirements.

A provider’s legal employment status is determined by applicable law and the actual working relationship.

Nothing in this Agreement removes statutory employment rights or other legal protections.

15. Customer Privacy and Confidentiality

Providers must protect customer information and use it only for legitimate OWVO service purposes.

Unauthorised disclosure, misuse of personal information and inappropriate contact with customers are prohibited.

Providers must comply with OWVO’s Privacy Policy and applicable data protection legislation.

16. Ratings, Complaints and Account Enforcement

OWVO may review customer feedback, service quality, cancellations, safety reports and complaints.

Fraudulent activity, serious misconduct or repeated breaches may result in:

* Formal warnings.
* Temporary restrictions.
* Account suspension.
* Permanent removal from the platform.

Providers may contact OWVO Support to request a review of decisions affecting their accounts.

17. Changes and Termination

OWVO may update this Agreement and notify providers of material changes, subject to applicable contractual and legal requirements.

Providers may stop offering services through the platform, subject to outstanding booking responsibilities and lawful contractual obligations.

This Agreement is governed by the laws of England and Wales, subject to applicable statutory rights.

⸻

PART D — PROVIDER ACCEPTANCE

40. Acceptance of Agreement

By accepting this Agreement, I confirm that I have read and understood the OWVO Provider Agreement and agree to comply with its professional standards, operational requirements and applicable legal obligations.

I acknowledge that OWVO has made its Provider Privacy Policy and Cookie Policy available to me.

I understand that continued access to the OWVO platform is subject to compliance with the applicable Agreement.

☐ I have read and accept the OWVO Provider Agreement.

Accept & Continue

⸻

© OWVO LTD. All rights reserved.`;

const PROVIDER_PRIVACY_BODY = `${PROVIDER_HEADER}

⸻

PART B — PROVIDER PRIVACY POLICY

18. Introduction

OWVO LTD is responsible for the personal information it processes as a data controller within the Provider application and associated services.

OWVO processes personal information in accordance with applicable UK data protection legislation, including the UK GDPR and Data Protection Act 2018, as amended.

19. Personal Information We Collect

Depending on the provider type and features used, OWVO collects information including:

Personal information

* Full name.
* Date of birth.
* Telephone number.
* Email address.
* Residential address.
* Profile photograph.

Identity and business verification

* Identity documents.
* Verification results.
* Insurance certificates.
* Business registration information.
* Service location and driveway photographs.
* Supporting verification documents.

Banking and financial information

* Bank name.
* Account holder name.
* Account number and sort code.
* Bank statements.
* Earnings and payout records.
* Commission and tax-related information.
* Payment and transaction references.

Location information

* Registered business or service location.
* Device location when permission is granted.
* Online and offline availability.
* Location information necessary for booking allocation and service delivery.

Operational information

* Booking history.
* Completed and cancelled washes.
* Customer ratings and reviews.
* Academy training progress.
* Support tickets and communications.

Technical information

* Device information.
* IP address.
* Application activity.
* Diagnostic and security information.

Information may be obtained from providers, their authorised representatives, customers, payment processors, verification services and devices.

20. How We Use Provider Information

OWVO uses personal information to:

* Create and manage provider accounts.
* Verify identity, insurance and bank details.
* Allocate and manage bookings.
* Process earnings and payouts.
* Monitor service quality and safety.
* Manage ratings, complaints and cancellations.
* Deliver training and operational notifications.
* Prevent fraud and protect account security.
* Meet applicable legal, financial and regulatory obligations.
* Improve the OWVO platform.

21. Lawful Bases for Processing

Depending on the processing activity, OWVO relies on:

* Contract: To manage provider registration, bookings, payments and contractual services.
* Legal obligation: To comply with applicable statutory, financial and regulatory requirements.
* Legitimate interests: To protect platform security, prevent fraud, investigate complaints and maintain service quality, subject to providers’ rights.
* Consent: For optional marketing, tracking technologies and other activities requiring consent.

Where identity verification involves biometric data used for unique identification, OWVO must also establish an appropriate additional legal condition and provide specific privacy information.

Providers may withdraw consent where processing relies on consent.

22. Location Permissions

OWVO uses location information to display provider locations, allocate nearby bookings and support relevant platform services.

Location information may be processed while a provider is online or completing a booking, including background location access where necessary and appropriately disclosed.

Providers may manage location permissions through their device settings.

Disabling necessary location access may limit booking and availability features.

The approved service address may be shared with customers when necessary to fulfil a confirmed booking.

23. Bank Details and Financial Security

Bank details and supporting statements are used for account verification, payout administration and fraud prevention.

Stripe and authorised payment or verification providers may process relevant financial information.

Access to bank statements and verification documents is restricted to authorised personnel and relevant service providers.

Saved account numbers and sort codes are displayed in masked format.

Changes to bank details require security verification and approval.

24. Information Sharing

OWVO may share necessary provider information with:

* Customers with relevant bookings.
* Stripe and authorised payment processors.
* Identity and bank verification services.
* Mapping and navigation providers.
* Hosting and technical service providers.
* Insurance companies and professional advisers.
* Tax authorities, regulators and law enforcement where legally justified.

Private residential addresses, banking documents and identity documents will be handled according to their legitimate operational purposes.

25. International Data Transfers

Where personal information is transferred outside the United Kingdom, OWVO will establish appropriate lawful safeguards.

Providers may contact OWVO for further information about relevant transfers and safeguards.

26. Data Security

OWVO uses appropriate technical and organisational measures to protect personal information against unauthorised access, misuse, alteration, loss and disclosure.

Access to sensitive provider information is limited according to legitimate operational responsibilities.

27. Data Retention

OWVO retains personal information for as long as reasonably necessary for its stated processing purposes.

Retention takes account of account activity, contractual responsibilities, applicable financial record requirements, fraud prevention and legal disputes.

Specific retention periods for identity documents, bank statements, financial records, location information and other records will be included in OWVO’s published data retention schedule.

28. Provider Data Protection Rights

Subject to applicable legal conditions, providers may have the right to:

* Access personal information.
* Correct inaccurate information.
* Request deletion.
* Restrict processing.
* Object to certain processing.
* Request data portability.
* Withdraw consent.
* Challenge relevant automated decisions and request human review where applicable.

Requests may be submitted through OWVO Support or the published privacy contact.

29. Account Deletion

Providers may request account deletion through the application or OWVO Support.

Information will be deleted or anonymised where applicable.

Certain records may be retained where necessary for outstanding bookings, financial reporting, legal compliance, dispute resolution or fraud prevention.

30. Marketing and Communications

Providers may manage optional promotional emails, SMS and notifications through available application settings or unsubscribe options.

Essential booking, payment, verification, security and operational communications may continue where necessary.

31. Privacy Complaints

Providers may contact OWVO regarding personal information or privacy concerns.

Privacy contact: [OWVO privacy email address]

Providers also have the right to complain to the Information Commissioner’s Office (ICO).

Website: www.ico.org.uk`;

const PROVIDER_COOKIE_BODY = `${PROVIDER_HEADER}

⸻

PART C — PROVIDER COOKIE POLICY

32. Introduction

This Cookie Policy explains how OWVO uses cookies and similar storage and access technologies within its Provider application and associated websites.

These technologies may include browser cookies, application storage, software development kits (SDKs), device identifiers and tracking pixels.

33. Essential Technologies

Essential technologies support:

* Secure account authentication.
* Session management.
* Provider availability.
* Booking notifications.
* Payment and account security.
* Fraud prevention.
* Remembering privacy preferences.

Where strictly necessary to deliver a requested service, these technologies may operate without optional tracking consent.

34. Functional Technologies

Where used, functional technologies help remember provider preferences and personalise application features.

Optional functional technologies are subject to applicable consent requirements.

35. Analytics Technologies

Where implemented, analytics technologies help OWVO understand application performance, identify technical problems and improve services.

Optional analytics tracking will require customer or provider consent under OWVO’s proposed consent approach.

36. Advertising and Marketing Technologies

Where implemented, marketing technologies may be used to measure advertising campaigns and deliver relevant promotions.

Optional advertising tracking will remain disabled until the provider gives the required consent.

37. Third-Party Technologies

Certain features may rely on third-party services, including:

* Stripe.
* Google Maps.
* Authorised communication services.
* Analytics and technical service providers.

OWVO’s published cookie register will identify the actual technologies used, their providers, purposes, durations and third-party access.

38. Managing Cookie Preferences

Providers may manage cookie preferences through:

Account → Safety & Policies → Cookie Preferences.

Available options will include:

* Accept All.
* Reject Optional Cookies.
* Manage Preferences.

Providers may withdraw or change optional tracking consent at any time.

Rejecting optional tracking will not prevent access to essential Provider application services.

39. Cookie Policy Updates

OWVO may update this Cookie Policy to reflect changes in technology, services and applicable legal requirements.

Providers will be notified and requested to renew consent where necessary.`;

const SAFETY_GUIDELINES_BODY = `${SAFETY_HEADER}

⸻

Our Commitment to Safety

OWVO is committed to maintaining a safe, professional and respectful environment for all customers, providers and local communities.

All residential driveway providers and traditional car wash businesses must comply with the following guidelines.

1. Payments

All OWVO bookings must be paid through the application. Cash payments and unauthorised off-platform transactions are prohibited.

2. Smoking and Vaping

Smoking and vaping are prohibited while carrying out customer services.

3. Alcohol and Drugs

Never provide services under the influence of alcohol, recreational drugs or substances that impair your ability to work safely.

4. Safe Working Environment

Maintain a clean, organised and safe working environment. Identify and prevent potential hazards before starting work.

5. Professional Appearance

Wear clean, suitable clothing and appropriate protective equipment.

6. Professional Behaviour

Treat everyone with dignity and respect. Discrimination, harassment, aggression, threatening behaviour and abusive language are strictly prohibited.

7. Respect Neighbours and Communities

Avoid excessive noise, loud music and unnecessary disruption. Respect neighbours and comply with approved operating hours.

8. Roads and Pavements

Do not obstruct roads, pavements, entrances or neighbouring driveways.

9. Customer and Vehicle Safety

Guide customers safely when parking. Keep pedestrians and children away from hazardous working areas. Only move customer vehicles with permission, a suitable driving licence and appropriate insurance.

10. Vehicle Protection

Protect customer vehicles, keys and personal belongings. Document existing damage where appropriate and immediately report any damage caused during a service.

11. Accidents and Emergencies

Stop work immediately if conditions become unsafe. Report accidents, injuries and serious incidents to OWVO Support. Contact emergency services on 999 when necessary and comply with applicable reporting requirements.

12. Account Security

Never share your OWVO account credentials. Impersonation, fraudulent activity and unauthorised account access are prohibited.

13. Authorised Providers

Individual providers must personally complete their accepted bookings. Approved car wash businesses may use authorised staff. Unauthorised job swapping is prohibited.

14. Approved Service Locations

Operate only from an OWVO-approved location with appropriate insurance and permissions. Residential providers must not display advertising signage outside their property. Required safety signage is permitted.

15. Customer Privacy and Professional Boundaries

Protect customer information. Inappropriate personal comments, unwanted contact, harassment and unauthorised photography are prohibited.

16. Equipment and Chemical Safety

Use suitable, well-maintained equipment and cleaning products. Follow manufacturers’ instructions, use appropriate protective equipment and RCD protection for electrical pressure washers, and never direct pressure washers towards people.

17. Environmental Responsibility

Dispose of wastewater and chemicals lawfully. Prevent contaminated water from entering surface water drains, waterways or groundwater. Obtain required permissions and follow applicable environmental regulations.

18. Legal Compliance and Service Responsibilities

Follow all applicable UK laws, OWVO policies and professional standards. Complete every service responsibly and accurately update booking statuses.

Violation of OWVO Rules and Regulations

Failure to comply with OWVO’s rules and regulations may result in:

* Formal warnings.
* Temporary account restrictions.
* Immediate account suspension.
* Permanent account deactivation.
* Removal from the OWVO platform.

Serious misconduct, fraudulent activity, unsafe behaviour or repeated violations may result in immediate and permanent account deactivation.

OWVO reserves the right to investigate violations and take proportionate action. Providers may contact OWVO Support to request a review.

Acceptance

☐ I have read, understood and agree to the OWVO Safety & Conduct Guidelines.

Accept & Continue

© OWVO LTD. All rights reserved.`;

export const POLICY_SEED_DOCUMENTS = [
  {
    audience: "customer",
    type: "customer_agreement",
    title: "Customer Agreement",
    body: CUSTOMER_AGREEMENT_BODY,
  },
  {
    audience: "customer",
    type: "cancellation_refund",
    title: "Cancellation & Refund Policy",
    body: CANCELLATION_REFUND_BODY,
  },
  {
    audience: "customer",
    type: "privacy_policy",
    title: "Customer Privacy Policy",
    body: CUSTOMER_PRIVACY_BODY,
  },
  {
    audience: "customer",
    type: "cookie_policy",
    title: "Cookie Policy",
    body: CUSTOMER_COOKIE_BODY,
  },
  {
    audience: "provider",
    type: "provider_agreement",
    title: "Provider Agreement",
    body: PROVIDER_AGREEMENT_BODY,
  },
  {
    audience: "provider",
    type: "privacy_policy",
    title: "Provider Privacy Policy",
    body: PROVIDER_PRIVACY_BODY,
  },
  {
    audience: "provider",
    type: "cookie_policy",
    title: "Provider Cookie Policy",
    body: PROVIDER_COOKIE_BODY,
  },
  {
    audience: "provider",
    type: "safety_guidelines",
    title: "Safety & Conduct Guidelines",
    body: SAFETY_GUIDELINES_BODY,
  },
].map((doc) => ({
  ...doc,
  version: SEED_VERSION,
  effectiveDate: EFFECTIVE_DATE_PLACEHOLDER,
}));

let seedPromise = null;

/**
 * v1.0 documents idempotently seed karta hai — server start par bhi
 * chalta hai aur pehli policy read par bhi, taake manual script ki
 * zaroorat na pare. Jo row pehle se hai wo chhui nahi jati
 * ($setOnInsert), is liye admin ki edits/publish/archive mehfooz rehte
 * hain aur restart par purani version dobara published nahi hoti.
 */
export const ensurePolicyDocumentsSeeded = () => {
  if (!seedPromise) {
    seedPromise = (async () => {
      const now = new Date();
      await PolicyDocument.bulkWrite(
        POLICY_SEED_DOCUMENTS.map((doc) => ({
          updateOne: {
            filter: {
              audience: doc.audience,
              type: doc.type,
              version: doc.version,
            },
            update: {
              $setOnInsert: {
                ...doc,
                status: "published",
                publishedAt: now,
                publishedBy: null,
              },
            },
            upsert: true,
          },
        })),
        { ordered: false }
      );
    })().catch((err) => {
      // Agli read par dobara koshish ho sakay.
      seedPromise = null;
      throw err;
    });
  }
  return seedPromise;
};
