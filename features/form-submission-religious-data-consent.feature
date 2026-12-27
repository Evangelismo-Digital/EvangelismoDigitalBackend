Feature: Consent for religious information on the evangelism form
  As a visitor of ApologetIA
  I want my decision for Jesus kept only when I say I am over 18 and authorise its use
  So that my religious information is never stored without my consent (LGPD, art. 11)

  Scenario: A decision with consent is kept, with the proof
    Given the API is running
    When the client sends a decision for Jesus with religiousDataConsent true
    Then the response status is 201
    And the decision is stored with the date and the text version of the consent

  Scenario: A decision without consent is dropped, and the contact still arrives
    Given the API is running
    When the client sends a decision for Jesus without religiousDataConsent
    Then the response status is 201
    And the contact is stored without the decision and without a consent
